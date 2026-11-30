"""Host API and durable task integration, without engine test fixtures. / 宿主接口和持久任务联调。"""
import asyncio
import json

from axc_agent_engine.tasks.context import TASK_PROMPT_PREFIX
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from axc_agent_engine.core.schema import LLMStreamChunk
from axc_agent_engine.tasks import TaskContract, TaskSubmission, RequirementRevision
from axc_agent_engine.tasks.binding import current_binding
from axc_agent_engine.tasks.errors import TaskError
from axc_agent_engine.tasks.service import TaskService
from server.app import create_app
from server.models import FixtureModel
from server.services.resources import HostService
from server.services.seed import GENERAL_ID
from server.services.task_projects import SCOPE
from server.routers.tasks import RootBody


class TaskModel(FixtureModel):
    def __init__(self, output=42, delay=0):
        self.output, self.delay, self.calls = output, delay, 0
        self.sources = []

    async def stream(self, messages, tools=None, **options):
        binding = current_binding()
        if binding is None:
            async for chunk in super().stream(messages, tools, **options):
                yield chunk
            return
        self.calls += 1
        prompt = next(m['content'] for m in messages if m['role'] == 'user'
                      and isinstance(m.get('content'), str) and m['content'].startswith(TASK_PROMPT_PREFIX))
        self.sources.append([r['source_text'] for r in json.loads(prompt.split('\n')[-1])['requirements']])
        await asyncio.sleep(self.delay)
        if self.output == 'error':
            raise RuntimeError('injected executor failure')
        if self.output == 'write_disconnect':
            await binding.begin_write('test_write', {'value': 1})
            raise TimeoutError('write acknowledgement lost')
        contract = binding.contract
        text = json.dumps({'output': self.output, 'completed_requirements': [r.requirement_id for r in contract.requirements],
                           'unfulfilled_requirements': [], 'artifacts': []})
        yield LLMStreamChunk(content_delta=text)


def body(key='request-1', **kwargs):
    return dict(idempotency_key=key, agent_id=GENERAL_ID, source_text='返回整数四十二，独立比较验证',
                objective='计算结果', output_schema={'type': 'integer'}, verifier_id='expected_result',
                rule={'expected': 42}, **kwargs)


def connect(client):
    assert client.post('/api/tasks/session', json={}, headers={'Origin': 'http://127.0.0.1:8765'}).status_code == 200


def wait_status(client, ident, statuses=('accepted', 'failed', 'blocked', 'cancelled', 'superseded')):
    for _ in range(500):
        response = client.get('/api/tasks/' + ident)
        assert response.status_code == 200, response.text
        value = response.json()
        if value['status'] in statuses:
            return value
        time.sleep(.01)
    raise AssertionError(value)


@pytest.mark.parametrize('output,status', [(42, 'accepted'), (41, 'failed'), ('write_disconnect', 'blocked'), ('error', 'blocked')])
def test_authoritative_status_and_restart(tmp_path, output, status):
    model = TaskModel(output)
    host = HostService(tmp_path, model, seed=True)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        response = client.post('/api/tasks', json=body())
        assert response.status_code == 200, response.text
        ident = response.json()['contract']['task_id']
        record = wait_status(client, ident)
        assert record['status'] == status, record
        assert model.calls == 1
        assert record['requirements'][0]['source_text'] == body()['source_text']
        assert model.sources == [[body()['source_text']]]
        assert record['attempts'][0]['attempt_id'] != record['attempts'][0]['run_id']
        events = client.get(f'/api/tasks/{ident}/events').json()
        assert len({e['sequence'] for e in events}) == len(events)
        if output in (41, 42):
            assert {'submitted', 'verifying'} <= {e['status'] for e in events}
            assert record['attempts'][0]['verifications'][0]['passed'] is (output == 42)
        if status == 'blocked':
            assert record['attempts'][0]['settlement'] == 'outcome_unknown'
            assert client.post(f'/api/tasks/{ident}/resolve', json={}).status_code in (404, 405)
            assert client.delete(f'/api/agents/{GENERAL_ID}').status_code == 400
        assert client.get(f'/api/tasks/{ident}/events?after_sequence={events[-1]["sequence"]}').json() == []
    reopened = HostService(tmp_path, TaskModel(), seed=False)
    with TestClient(create_app(reopened), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        restored = client.get('/api/tasks/' + ident).json()
        assert restored['status'] == status
        assert restored['attempts'] == record['attempts']
        assert client.get(f'/api/tasks/{ident}/events').json() == events
        assert reopened.model.calls == 0


def test_idempotency_cas_cancellation_and_scope(tmp_path):
    model = TaskModel(delay=1)
    host = HostService(tmp_path, model, seed=True)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        assert client.get('/api/tasks').status_code == 401
        assert client.post('/api/tasks/session', headers={'Origin': 'https://evil.test'}).status_code == 403
        connect(client)
        with ThreadPoolExecutor(2) as pool:
            responses = list(pool.map(lambda _: client.post('/api/tasks', json=body()), range(2)))
        assert [r.status_code for r in responses] == [200, 200], [r.text for r in responses]
        ident = responses[0].json()['contract']['task_id']
        assert responses[1].json()['contract']['task_id'] == ident
        assert len(client.get('/api/tasks').json()) == 1
        changed = {**body(), 'objective': 'different contract'}
        response = client.post('/api/tasks', json=changed)
        assert response.status_code == 409 and response.json()['code'] == 'idempotency_conflict'
        assert client.post('/api/tasks', json={**body(), 'scope_id': 'evil'}).status_code == 422
        for suffix in ('', '/events', '/artifacts/secret'):
            assert client.get(f'/api/tasks/{ident}{suffix}?scope_id=evil').status_code == 403
        wait_status(client, ident, ('running',))
        for _ in range(200):
            if model.calls == 1:
                break
            time.sleep(.005)
        assert model.calls == 1
        record = client.get('/api/tasks/' + ident).json()
        version = record['state_version']
        request = {'expected_version': version, 'reason': 'user stopped'}
        cancelled = client.post(f'/api/tasks/{ident}/cancel', json=request)
        assert cancelled.status_code == 200, cancelled.text
        assert cancelled.json()['status'] == 'cancel_requested'
        stale = client.post(f'/api/tasks/{ident}/cancel', json=request)
        assert stale.status_code == 409 and stale.json()['code'] == 'revision_conflict'
        assert wait_status(client, ident)['status'] == 'blocked'
        assert model.calls == 1
        assert client.get(f'/api/tasks/{ident}/artifacts/nope').status_code == 403


@pytest.mark.parametrize('change', [
    {'objective': ''}, {'agent_id': 5}, {'extra': True}, {'verifier_id': 'always_true'},
    {'rule': {}}, {'policy': {'required_input_bytes': '100'}}, {'output_schema': {'type': 'no-such-type'}},
])
def test_invalid_input_rejected(tmp_path, change):
    host = HostService(tmp_path, TaskModel(), seed=True)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        response = client.post('/api/tasks', json={**body(), **change})
        assert response.status_code in (400, 422), response.text
        assert client.get('/api/tasks').json() == []


def test_requirements_history_and_utf8_budget(tmp_path):
    host = HostService(tmp_path, TaskModel(), seed=True)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        response = client.post('/api/tasks', json=body())
        ident = response.json()['contract']['task_id']
        record = wait_status(client, ident)
        assert record['current']
        response = client.post(f'/api/tasks/{ident}/revision', json={'expected_revision': 1, 'source_text': '现在需要四十三'})
        assert response.status_code == 200, response.text
        record = client.get('/api/tasks/' + ident).json()
        assert record['status'] == 'accepted' and not record['current']
        assert record['latest_requirements'][0]['revision'] == 2
        assert client.post(f'/api/tasks/{ident}/revision', json={'expected_revision': 1, 'source_text': '旧页面'}).status_code == 409
        response = client.post('/api/tasks', json=body('budget', policy={'required_input_bytes': len(body()['source_text'] + body()['objective'])}))
        assert response.status_code == 400, response.text
        assert response.json()['code'] == 'required_input_overflow'
        assert host.model.calls == 1


@pytest.mark.asyncio
async def test_multi_worker_claim_and_dependency_cycle(tmp_path):
    shared = TaskModel(delay=.1)
    first = HostService(tmp_path, shared, seed=True)
    second = HostService(tmp_path, shared)
    try:
        result = await first.project_tasks.create(RootBody(**body()))
        await second.agent(GENERAL_ID)
        ident = result['contract']['task_id']
        await asyncio.gather(first.engine.tasks.execute(ident), second.engine.tasks.execute(ident))
        record = await first.engine.tasks.get(ident)
        assert record.status == 'accepted' and shared.calls == 1 and len(record.attempts) == 1
        a = record.contract.model_copy(update={'task_id': 'a', 'dependencies': ('b',)})
        b = record.contract.model_copy(update={'task_id': 'b', 'dependencies': ('a',)})
        with pytest.raises(TaskError, match='cycle'):
            await first.engine.tasks.submit_many((TaskSubmission(contract=a, idempotency_key='a'),
                                                  TaskSubmission(contract=b, idempotency_key='b')))
        foreign = TaskService(first.project_tasks.store, 'another-project')
        with pytest.raises(TaskError):
            await foreign.get(ident)
        with pytest.raises(TaskError):
            await foreign.cancel(ident, record.state_version, 'cross scope')
    finally:
        await first.close()
        await second.close()


class CollaborationModel(TaskModel):
    def __init__(self, wrong=False):
        super().__init__()
        self.wrong = wrong

    async def stream(self, messages, tools=None, **options):
        binding = current_binding()
        contract = binding.contract
        refs = [r.requirement_id for r in contract.requirements]
        results = [json.loads(m['content']) for m in messages if m['role'] == 'tool']
        name, arguments, artifacts = '', {}, []
        child_id = contract.task_id + '-child'
        if contract.parent_task_id is None and not results:
            name = 'delegate_task'
            arguments = dict(task_id=child_id, idempotency_key=child_id, agent_name='coder',
                objective='实现纯函数 add(a,b)，发布 text/x-python 产物', requirement_ids=refs,
                output_schema={'type': 'integer'}, checks=[c.model_dump(mode='json') for c in contract.checks])
        elif contract.parent_task_id is None and len(results) == 1:
            name, arguments = 'wait_task', {'task_id': child_id, 'timeout_seconds': 5}
        elif contract.parent_task_id is not None and not results:
            name = 'publish_task_artifact'
            source = 'def add(a, b):\n    return a - b\n' if self.wrong else 'def add(a, b):\n    return a + b\n'
            arguments = {'content': source, 'media_type': 'text/x-python'}
        elif contract.parent_task_id is not None:
            artifacts = [results[-1]]
        else:
            artifacts = results[-1]['attempts'][-1]['result']['artifacts']
        if name:
            yield LLMStreamChunk(tool_call_delta={'index': 0, 'id': f'call-{len(results)}', 'type': 'function',
                'function': {'name': name, 'arguments': json.dumps(arguments)}}, finish_reason='tool_calls')
        else:
            yield LLMStreamChunk(content_delta=json.dumps({'output': 42, 'completed_requirements': refs,
                'unfulfilled_requirements': [], 'artifacts': artifacts}))


def engineering_agents(host):
    from server.schemas import AgentInput
    for ident in ('lead', 'coder'):
        host.agents_svc.save(AgentInput.model_validate({'name': ident, 'strategy': 'react', 'models': {},
            'runtime': {'maxRounds': 10}, 'plugins': {'collaboration': {'enabled': True, 'config': {}}},
            'bindings': {}}), fixed_id=ident)


def engineering_body(key='engineering'):
    return {**body(key), 'agent_id': 'lead', 'collaborators': ['coder'],
        'source_text': '实现 add(a,b) 纯算术函数，由子任务发布源代码，不允许外部写入，独立用例必须通过',
        'objective': '委派 coder 实现 add(a,b)，等待子任务验收，并转交其产物用于独立集成验收',
        'verifier_id': 'python_function', 'rule': {'function': 'add', 'cases': [
            {'args': [2, 3], 'expected': 5}, {'args': [-2, 3], 'expected': 1}, {'args': [0, 0], 'expected': 0}]}}


def test_parent_child_artifact_and_independent_integration(tmp_path):
    host = HostService(tmp_path, CollaborationModel())
    engineering_agents(host)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        response = client.post('/api/tasks', json=engineering_body())
        assert response.status_code == 200, response.text
        root = wait_status(client, response.json()['contract']['task_id'])
        assert root['status'] == 'accepted', root
        records = client.get('/api/tasks').json()
        assert len(records) == 2
        child = next(r for r in records if r['contract']['parent_task_id'])
        assert child['status'] == 'accepted'
        assert child['contract']['parent_task_id'] == root['contract']['task_id']
        assert child['contract']['requirements'] == root['contract']['requirements']
        artifact = root['attempts'][-1]['result']['artifacts'][0]
        assert artifact['producer_task_id'] == child['contract']['task_id']
        assert artifact['producer_attempt_id'] == child['attempts'][-1]['attempt_id']
        path = f"/api/tasks/{root['contract']['task_id']}/artifacts/{artifact['artifact_id']}"
        response = client.get(path)
        assert response.status_code == 200 and 'a + b' in response.text
        assert response.headers['x-content-type-options'] == 'nosniff'
        assert 'attachment' in response.headers['content-disposition']
        for record in records:
            assert record['attempts'][-1]['verifications'][0]['passed'] is True
        assert host.project_tasks.resources.max_concurrent == 1


def test_wrong_function_is_rejected_without_success(tmp_path):
    host = HostService(tmp_path, CollaborationModel(wrong=True))
    engineering_agents(host)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        response = client.post('/api/tasks', json={**engineering_body(), 'agent_id': 'coder'})
        root = wait_status(client, response.json()['contract']['task_id'])
        assert root['status'] != 'accepted'
        records = client.get('/api/tasks').json()
        child = next(r for r in records if r['contract']['parent_task_id'])
        assert child['attempts'][-1]['verifications'][0]['passed'] is False
        assert child['status'] in ('failed', 'blocked')


@pytest.mark.asyncio
async def test_requirement_invalidation_transitive_and_child_reconciliation(tmp_path):
    from axc_agent_engine.tasks import AcceptanceCheck, RequirementRef
    from axc_agent_engine.tasks.contracts import SettlementStatus
    host = HostService(tmp_path, TaskModel(), seed=True)
    try:
        root = await host.project_tasks.create(RootBody(**body()))
        runtime = host.engine.tasks
        accepted = await runtime.execute(root['contract']['task_id'])
        await runtime.requirements.create(RequirementRevision(scope_id=SCOPE, requirement_id='consumer',
                                                               revision=1, source_text='消费旧结果'))
        consumer = accepted.contract.model_copy(update={'task_id': 'consumer', 'dependencies': (accepted.contract.task_id,),
            'requirements': (RequirementRef(requirement_id='consumer', revision=1),),
            'checks': (AcceptanceCheck(check_id='check', verifier_id='expected_result', requirement_ids=('consumer',), rule={'expected': 42}),)})
        await runtime.submit(consumer, 'consumer')
        consumer_record = await runtime.get('consumer')
        lease = await runtime.service.claim('consumer', 'worker', consumer_record.state_version)
        child = consumer.model_copy(update={'task_id': 'child', 'parent_task_id': 'consumer',
                                            'parent_attempt_id': lease.attempt_id, 'dependencies': ()})
        await runtime.submit(child, 'child')
        await runtime.submit(consumer.model_copy(update={'task_id': 'transitive', 'dependencies': ('consumer',)}), 'transitive')
        ref = accepted.contract.requirements[0]
        revision = await runtime.requirements.get(ref.requirement_id)
        await runtime.requirements.revise(revision.model_copy(update={'revision': 2, 'source_text': '新需求'}), 1)
        assert (await runtime.get('consumer')).status == 'cancel_requested'
        assert (await runtime.get('child')).status == 'superseded'
        assert (await runtime.get('transitive')).status == 'superseded'
        assert not (await host.project_tasks.public(accepted))['current']
        with pytest.raises(TaskError, match='outdated'):
            await runtime.submit(consumer.model_copy(update={'task_id': 'late'}), 'late')
        blocked = await runtime.service.settle(lease, 'unconfirmed write', SettlementStatus.UNKNOWN)
        assert blocked.status == 'blocked'
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_checkpoint_cannot_resume_or_fork_from_chat(tmp_path):
    host = HostService(tmp_path, TaskModel(), seed=True)
    try:
        created = await host.project_tasks.create(RootBody(**body()))
        result = await host.engine.tasks.execute(created['contract']['task_id'])
        run = result.attempts[-1].run_id
        checkpoints = await host.checkpoints.list(run)
        assert checkpoints and all(c.state.get('task_attempt') for c in checkpoints)
        agent = await host.agent(GENERAL_ID)
        with pytest.raises(ValueError, match='TaskRuntime'):
            await agent.fork_run(run, checkpoints[0].id)
        await host.checkpoints.delete_run(run)
        await host.checkpoints.save(checkpoints[0])
        with pytest.raises(TaskError, match='TaskRuntime'):
            await agent.resume(run)
        assert host.model.calls == 1
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_lost_process_lease_recovers_without_reexecution(tmp_path):
    host = HostService(tmp_path, TaskModel(), seed=True)
    created = await host.project_tasks.create(RootBody(**body(policy={'lease_seconds': 1})))
    ident = created['contract']['task_id']
    lease = await host.engine.tasks.service.claim(ident, 'dead-worker', created['state_version'])
    from axc_agent_engine.tasks.binding import TaskBinding
    record = await host.engine.tasks.get(ident)
    await TaskBinding(record.contract, lease, host.engine.tasks.service, 'required').begin_write('write', {})
    await host.close()
    await asyncio.sleep(1.05)
    reopened = HostService(tmp_path, TaskModel())
    try:
        await reopened.recover()
        recovered = await reopened.engine.tasks.get(ident)
        assert recovered.status == 'blocked'
        assert len(recovered.attempts) == 1 and recovered.attempts[0].attempt_id == lease.attempt_id
        assert recovered.attempts[0].settlement == 'outcome_unknown'
        assert reopened.model.calls == 0
        assert (await reopened.engine.tasks.events(ident))[-1].status == 'blocked'
    finally:
        await reopened.close()


@pytest.mark.asyncio
async def test_ready_root_restores_collaborators_and_identity(tmp_path):
    host = HostService(tmp_path, CollaborationModel())
    engineering_agents(host)
    created = await host.project_tasks.create(RootBody(**engineering_body()))
    ident = created['contract']['task_id']
    assert await host.project_tasks.agent_busy('coder')
    await host.close()
    reopened = HostService(tmp_path, CollaborationModel())
    try:
        await reopened.recover()
        for _ in range(200):
            record = await reopened.engine.tasks.get(ident)
            if record.status == 'accepted':
                break
            await asyncio.sleep(.02)
        assert record.status == 'accepted'
        assert len(await reopened.engine.tasks.service.list_tasks()) == 2
        assert not await reopened.project_tasks.agent_busy('coder')
    finally:
        await reopened.close()


class InvalidToolModel(TaskModel):
    async def stream(self, messages, tools=None, **options):
        if not any(m['role'] == 'tool' for m in messages):
            yield LLMStreamChunk(tool_call_delta={'index': 0, 'id': 'bad', 'type': 'function',
                'function': {'name': 'publish_task_artifact', 'arguments': '{}'}}, finish_reason='tool_calls')
            return
        async for chunk in super().stream(messages, tools, **options):
            yield chunk


@pytest.mark.asyncio
async def test_invalid_tool_arguments_never_record_unknown_write(tmp_path):
    host = HostService(tmp_path, InvalidToolModel())
    engineering_agents(host)
    try:
        created = await host.project_tasks.create(RootBody(**{**body(), 'agent_id': 'lead'}))
        record = await host.engine.tasks.execute(created['contract']['task_id'])
        assert record.status == 'accepted'
        assert record.attempts[-1].effects == ()
        assert record.attempts[-1].settlement == 'known'
    finally:
        await host.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('tamper', [False, True])
async def test_unrelated_artifact_is_not_candidate_authority(tmp_path, tamper):
    host = HostService(tmp_path, CollaborationModel())
    engineering_agents(host)
    try:
        created = await host.project_tasks.create(RootBody(**engineering_body()))
        accepted = await host.engine.tasks.execute(created['contract']['task_id'])
        reference = accepted.attempts[-1].result.artifacts[0]
        if tamper:
            reference = reference.model_copy(update={'size': reference.size + 1})

        class Stealer(TaskModel):
            async def stream(self, messages, tools=None, **options):
                refs = [r.requirement_id for r in current_binding().contract.requirements]
                yield LLMStreamChunk(content_delta=json.dumps({'output': 42, 'completed_requirements': refs,
                    'unfulfilled_requirements': [], 'artifacts': [reference.model_dump(mode='json')]}))

        await host.unload_agent('lead')
        host.model = Stealer()
        created = await host.project_tasks.create(RootBody(**{**body('unrelated'), 'agent_id': 'lead'}))
        with pytest.raises(TaskError, match='modified' if tamper else 'authority'):
            await host.engine.tasks.execute(created['contract']['task_id'])
        record = await host.engine.tasks.get(created['contract']['task_id'])
        assert record.status == 'blocked' and record.attempts[-1].result is None
        with pytest.raises(TaskError):
            await host.project_tasks.artifact(record.contract.task_id, reference.artifact_id)
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_parent_reconciliation_requires_children_first(tmp_path):
    from axc_agent_engine.tasks.contracts import SettlementStatus
    host = HostService(tmp_path, TaskModel(), seed=True)
    try:
        created = await host.project_tasks.create(RootBody(**body()))
        service = host.engine.tasks.service
        parent = await service.get(created['contract']['task_id'])
        lease = await service.claim(parent.contract.task_id, 'worker', parent.state_version)
        child_contract = parent.contract.model_copy(update={'task_id': 'child', 'parent_task_id': parent.contract.task_id,
                                                            'parent_attempt_id': lease.attempt_id})
        child = await host.engine.tasks.submit(child_contract, 'child')
        child_lease = await service.claim('child', 'worker', child.state_version)
        parent = await service.settle(lease, 'write acknowledgement lost', SettlementStatus.UNKNOWN)
        with pytest.raises(TaskError, match='descendants'):
            await service.resolve(parent.contract.task_id, parent.state_version, 'stop_with_known_effects')
        child = await service.settle(child_lease, 'child write acknowledgement lost', SettlementStatus.UNKNOWN)
        with pytest.raises(TaskError, match='descendants'):
            await service.resolve(parent.contract.task_id, parent.state_version, 'stop_with_known_effects')
        assert child.status == 'blocked'
        assert (await service.get(parent.contract.task_id)).status == 'blocked'
        requirement = await host.engine.tasks.requirements.get(parent.contract.requirements[0].requirement_id)
        await host.engine.tasks.requirements.revise(requirement.model_copy(update={'revision': 2}), 1)
        updated = {**body('new-version'), 'requirement_task_id': parent.contract.task_id, 'requirement_revision': 2}
        with pytest.raises(TaskError, match='先结算'):
            await host.project_tasks.create(RootBody(**updated))
    finally:
        await host.close()


def test_cross_scope_http_queries_and_origin_proxy(tmp_path):
    host = HostService(tmp_path, TaskModel(), seed=True)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        assert client.post('/api/tasks/session', headers={'Origin': 'http://127.0.0.1:5173'}, json={}).status_code == 200
        response = client.post('/api/tasks', json=body())
        ident = response.json()['contract']['task_id']
        wait_status(client, ident)
        for suffix in ('', '/events', '/artifacts/nope'):
            assert client.get(f'/api/tasks/{ident}{suffix}', headers={'Sec-Fetch-Site': 'cross-site'}).status_code == 403
        async def other_scope():
            from axc_agent_engine.tasks.requirements import RequirementService
            record = await host.engine.tasks.get(ident)
            requirement = await host.engine.tasks.requirements.get(record.contract.requirements[0].requirement_id)
            await RequirementService(host.project_tasks.store, 'foreign').create(
                requirement.model_copy(update={'scope_id': 'foreign'}))
            await TaskService(host.project_tasks.store, 'foreign').submit(
                record.contract.model_copy(update={'scope_id': 'foreign', 'task_id': 'foreign-task'}), 'foreign-key')
        client.portal.call(other_scope)
        for suffix in ('', '/events', '/artifacts/nope'):
            assert client.get(f'/api/tasks/foreign-task{suffix}').status_code == 404
        assert client.post('/api/tasks/foreign-task/cancel',
                           json={'expected_version': 1, 'reason': 'cross scope'}).status_code == 404
        client.cookies.clear()
        for suffix in ('', '/events', '/artifacts/nope'):
            assert client.get(f'/api/tasks/{ident}{suffix}').status_code == 401
        assert client.post(f'/api/tasks/{ident}/cancel', json={'expected_version': 1, 'reason': 'evil'}).status_code == 401


def test_invalid_task_storage_fails_without_memory_fallback(tmp_path):
    folder = tmp_path / 'tasks'
    folder.mkdir()
    (folder / 'tasks.sqlite').write_bytes(b'broken sqlite')
    host = HostService(tmp_path, TaskModel(), seed=True)
    import sqlite3
    with pytest.raises(sqlite3.DatabaseError):
        with TestClient(create_app(host), base_url='http://127.0.0.1:8765'):
            pass
    host.db.close()


def test_original_constraint_json_and_error_redaction(tmp_path):
    host = HostService(tmp_path, TaskModel(), seed=True)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        constraints = [{'constraint_id': 'no-shell', 'text': '不得执行命令',
                        'kind': 'forbidden_capabilities', 'values': ['shell']}]
        response = client.post('/api/tasks', json={**body(), 'constraints': constraints})
        assert response.status_code == 200, response.text
        task = wait_status(client, response.json()['contract']['task_id'])
        assert task['requirements'][0]['constraints'][0]['values'] == ['shell']
        assert task['contract']['constraints'][0]['text'] == '不得执行命令'
        revised = client.post(f"/api/tasks/{task['contract']['task_id']}/revision",
                              json={'expected_revision': 1, 'source_text': '新需求仍然禁止执行命令'})
        assert revised.status_code == 200
        assert revised.json()['constraints'][0]['values'] == ['shell']
        assert host.project_tasks.public_error('failed /Users/user/private/data/secret.key') == 'failed [内部路径]'
        assert 'worker_id' not in task['attempts'][0] and 'workspace' not in task['attempts'][0]


def test_task_cookie_is_shared_by_workers_but_bound_to_project(tmp_path):
    first = HostService(tmp_path / 'project', TaskModel(), seed=True)
    second = HostService(tmp_path / 'project', TaskModel())
    other = HostService(tmp_path / 'other', TaskModel(), seed=True)
    with TestClient(create_app(first), base_url='http://127.0.0.1:8765') as left:
        connect(left)
        with TestClient(create_app(second), base_url='http://127.0.0.1:8765') as right:
            right.cookies.update(left.cookies)
            assert right.get('/api/tasks').status_code == 200
        with TestClient(create_app(other), base_url='http://127.0.0.1:8765') as foreign:
            foreign.cookies.update(left.cookies)
            assert foreign.get('/api/tasks').status_code == 401


@pytest.mark.asyncio
async def test_two_live_host_workers_load_new_agents_before_claim(tmp_path):
    model = CollaborationModel()
    first = HostService(tmp_path, model)
    engineering_agents(first)
    second = HostService(tmp_path, model)
    try:
        await first.recover()
        await second.recover()
        created = await first.project_tasks.create(RootBody(**engineering_body()))
        for _ in range(250):
            record = await first.engine.tasks.get(created['contract']['task_id'])
            if record.status in ('accepted', 'blocked', 'failed'):
                break
            await asyncio.sleep(.02)
        assert record.status == 'accepted', record.reason
        records = await first.engine.tasks.service.list_tasks()
        assert len(records) == 2 and all(len(r.attempts) == 1 for r in records)
        assert first.project_tasks.health()['running'] and second.project_tasks.health()['running']
        assert first.agents_svc.runtime_dir != second.agents_svc.runtime_dir
    finally:
        await first.close()
        await second.close()


def test_new_root_binds_published_revision_without_rewriting_source(tmp_path):
    host = HostService(tmp_path, TaskModel(), seed=True)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        original = client.post('/api/tasks', json=body()).json()
        ident = original['contract']['task_id']
        wait_status(client, ident)
        assert client.post(f'/api/tasks/{ident}/revision',
                           json={'expected_revision': 1, 'source_text': '新版原文：仍然需要四十二'}).status_code == 200
        revised = {**body('revision-2'), 'requirement_task_id': ident, 'requirement_revision': 2,
                   'source_text': '新版原文：仍然需要四十二'}
        assert client.post('/api/tasks', json={**revised, 'source_text': '猜测的摘要'}).status_code == 409
        response = client.post('/api/tasks', json=revised)
        assert response.status_code == 200, response.text
        current = wait_status(client, response.json()['contract']['task_id'])
        assert current['current'] and current['status'] == 'accepted'
        assert current['contract']['requirements'][0] == {**original['contract']['requirements'][0], 'revision': 2}
        assert len(client.get('/api/tasks').json()) == 2
        assert client.post('/api/tasks', json=revised).json()['contract']['task_id'] == current['contract']['task_id']


def test_execution_timeout_is_blocked_without_automatic_retry(tmp_path):
    host = HostService(tmp_path, TaskModel(delay=10), seed=True)
    with TestClient(create_app(host), base_url='http://127.0.0.1:8765') as client:
        connect(client)
        response = client.post('/api/tasks', json=body(policy={'execution_timeout_seconds': 1}))
        ident = response.json()['contract']['task_id']
        record = wait_status(client, ident)
        assert record['status'] == 'blocked'
        assert record['attempts'][-1]['settlement'] == 'outcome_unknown'
        assert len(record['attempts']) == 1 and host.model.calls == 1
        replay = client.post('/api/tasks', json=body(policy={'execution_timeout_seconds': 1}))
        assert replay.status_code == 200 and replay.json()['status'] == 'blocked'
        assert len(client.get('/api/tasks').json()) == 1 and host.model.calls == 1


@pytest.mark.asyncio
async def test_plain_chat_cannot_delegate_without_explicit_root(tmp_path):
    from test_sessions import Script
    host = HostService(tmp_path, Script())
    engineering_agents(host)
    proposal = {'task_id': 'illegal', 'idempotency_key': 'illegal', 'agent_name': 'coder',
        'objective': '不能从普通聊天委派', 'requirement_ids': ['fake'], 'output_schema': {'type': 'integer'},
        'checks': [{'check_id': 'check', 'verifier_id': 'expected_result', 'requirement_ids': ['fake'],
                    'rule': {'expected': 42}}]}
    try:
        scope = {'key': 'local'}
        conversation = host.create('conversation', scope, 'lead')
        await host.command('conversation', conversation['id'], scope, {'type': 'send', 'mode': 'send',
            'requestId': 'ordinary', 'text': '#call delegate_task ' + json.dumps(proposal), 'attachments': []})
        await host.tasks['conversation:' + conversation['id']]
        assert host.snapshot('conversation', conversation['id'], scope)['meta']['status'] == 'failed'
        assert await host.engine.tasks.service.list_tasks() == []
    finally:
        await host.close()
