"""Host-side plugin contract, manual calls and approval self-check integration.

These tests target the Engine contract documented in docs/TOOL_CALLS.zh-CN.md. They do not define a second
compatibility path for the pre-contract Engine.
"""
import asyncio
import time

import pytest
import yaml
from fastapi.testclient import TestClient
from axc_agent_engine.host import ProviderError, ToolArtifactRef, ToolCallResult

from server.app import create_app
from server.models import FixtureModel
from server.schemas import AgentInput, SkillInput
from server.services.interaction import PromptChannel, needs_user
from server.services.resources import HostService
from server.services.seed import GENERAL_ID, seed

SCOPE = {'key': 'local'}


def test_invalid_approval_mode_fails_closed():
    with pytest.raises(ValueError, match='未知审批模式'):
        needs_user('unknown', 'safe')


def agent_body(name='契约 Agent', **extra):
    return {'name': name, 'strategy': 'react', 'runtime': {}, 'models': {}, 'plugins': {}, 'bindings': {},
            **extra}


def result(success=True, content=None, error=None, duration=3, artifacts=None):
    return ToolCallResult(run_id='engine-run', tool_call_id='engine-call', tool_name='file_read', arguments={},
                          success=success, content=content, error=error, duration_ms=duration,
                          artifacts=artifacts or [])


async def until(predicate, timeout=2):
    async with asyncio.timeout(timeout):
        while not predicate():
            await asyncio.sleep(0.005)


@pytest.mark.asyncio
async def test_seed_resumes_after_partial_failure(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    original = host.knowledge.save
    calls = 0

    async def fail_once(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError('BGE unavailable')
        return await original(*args, **kwargs)

    host.knowledge.save = fail_once
    try:
        with pytest.raises(RuntimeError, match='BGE unavailable'):
            await seed(host)
        await seed(host)
        assert len([row for row in host.skills.items.all() if row['name'] == 'concise-answer']) == 1
        assert host.db.get('meta', 'seeded') is True
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_seed_resumes_document_after_partial_failure(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    original = host.knowledge.add_text
    calls = 0

    async def fail_once(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError('embedding unavailable')
        return await original(*args, **kwargs)

    host.knowledge.add_text = fail_once
    try:
        with pytest.raises(RuntimeError, match='embedding unavailable'):
            await seed(host)
        await seed(host)
        kb = next(row for row in host.knowledge.items.all() if row['name'] == '工作台说明')
        assert [doc['title'] for doc in host.knowledge.documents(kb['id'])] == ['工作台简介']
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_seed_does_not_adopt_disabled_namesake(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    try:
        host.skills.save(SkillInput.model_validate({'name': 'concise-answer', 'instructions': 'disabled',
                                                   'enabled': False}))
        await seed(host)
        skill = next(row for row in host.skills.items.all() if row['name'].startswith('concise-answer-demo'))
        agent = host.agents_svc.items.get(GENERAL_ID)
        assert skill['enabled'] and agent['bindings']['skills'] == [skill['id']]
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_render_preserves_self_check_and_public_enabled_plugins(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    try:
        setting = {'enabled': True, 'config': {'self_check': {'enabled': True, 'guideline': '先自行核实来源'}}}
        saved = host.agents_svc.save(AgentInput.model_validate(agent_body(
            plugins={'human_in_the_loop': setting, 'safety': {'enabled': True, 'config': {}}})))
        config = yaml.safe_load(host.agents_svc.yaml_text(saved))
        hitl = config['plugins']['human_in_the_loop']
        assert hitl['self_check'] == {'enabled': True, 'guideline': '先自行核实来源'}
        assert hitl['enabled'] is True and hitl['ask_human'] is True and hitl['risk_threshold'] == 'moderate'
        assert hitl['auto_approve'] == []
        assert saved['enabledPlugins'] == ['human_in_the_loop', 'react', 'safety']

        blank = host.agents_svc.items.get(saved['id'])
        blank['plugins']['human_in_the_loop']['config']['self_check']['guideline'] = '  '
        errors = host.agents_svc.definition_errors(blank)
        assert errors == [{'path': 'plugins.human_in_the_loop.config.self_check.guideline',
                           'message': '开启人工交互自检时，询问准则不能为空'}]
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_binding_validation_and_session_operation_grant(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    try:
        skill = host.skills.save(SkillInput.model_validate({'name': 'one', 'instructions': 'one'}))
        body = agent_body(bindings={'skills': [skill['id'], skill['id']], 'knowledge': [], 'graph': None})
        with pytest.raises(ValueError, match='重复'):
            host.agents_svc.save(AgentInput.model_validate(body))
        missing = agent_body(bindings={'skills': [], 'knowledge': [], 'graph': 'missing'})
        with pytest.raises(ValueError, match='不存在'):
            host.agents_svc.save(AgentInput.model_validate(missing))
        saved = host.agents_svc.save(AgentInput.model_validate(agent_body(runtime={'sessionOperations': True})))
        config = yaml.safe_load(host.agents_svc.yaml_text(saved))
        assert 'session_operate' in config['runtime']['allowed_capabilities']
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_standalone_manual_call_uses_tools_workspace_and_separate_log(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    seen = []

    async def call_tool(plugin, tool, arguments, *, config, workspace, options):
        seen.append((plugin, tool, arguments, config, workspace, options))
        return result(content={'echo': arguments}, artifacts=[ToolArtifactRef('artifact-1', 'text', 1)])

    host._tool_host().call_tool = call_tool
    try:
        started = host.start_tool_call({'plugin': 'builtin_tools', 'tool': 'file_read',
                                        'arguments': {'path': 'README.md'}, 'config': {'load': ['file_read']}})
        task = host.tool_tasks[started['id']]
        await task
        saved = host.get_tool_call(started['id'])
        assert saved['status'] == 'succeeded' and saved['initiator'] == 'human'
        assert saved['result'] == {'runId': 'engine-run', 'toolCallId': 'engine-call', 'toolName': 'file_read',
                                   'arguments': {}, 'success': True,
                                   'content': {'echo': {'path': 'README.md'}}, 'error': None,
                                   'durationMs': 3, 'artifacts': [{'id': 'artifact-1', 'kind': 'text', 'size': 1,
                                                                 'metadata': {}}]}
        plugin, tool, arguments, config, workspace, options = seen[0]
        assert (plugin, tool, arguments) == ('builtin_tools', 'file_read', {'path': 'README.md'})
        assert workspace == str(tmp_path / 'workspaces' / '_tools')
        assert options.initiator == 'human' and options.run_id == saved['runId']
        assert options.run_id != saved['id']
        assert options.metadata['tenant_id'] == 'local' and options.metadata['session_id'] == saved['runId']
        assert host.runs.query() == [] and host.tool_failures.errors == {}
        assert host.db.get('tool_call', saved['id']) == saved
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_agent_manual_call_uses_selected_agent_and_history_is_twenty(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    saved = host.agents_svc.save(AgentInput.model_validate(agent_body(
        plugins={'builtin_tools': {'enabled': True, 'config': {'load': ['file_read']}}})))
    seen = []

    class Agent:
        async def call_tool(self, name, arguments, *, options):
            seen.append((name, arguments, options))
            return result(content='ok')

    async def selected_agent(ident, manual=False, exclude_tool_call=None):
        assert ident == saved['id'] and manual is True
        return Agent()

    host.agent = selected_agent
    try:
        ids = []
        for index in range(22):
            started = host.start_tool_call({'plugin': 'builtin_tools', 'tool': 'file_read', 'agentId': saved['id'],
                                            'arguments': {'index': index}})
            ids.append(started['id'])
            await host.tool_tasks[started['id']]
        history = host.list_tool_calls('builtin_tools', 'file_read')
        assert len(history) == 20 and [row['id'] for row in history] == list(reversed(ids[-20:]))
        assert all(name == 'file_read' and options.initiator == 'human' for name, _, options in seen)
        assert host.runs.query() == []
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_history_pruning_never_removes_running_calls(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    release = asyncio.Event()

    async def call_tool(plugin, tool, arguments, *, config, workspace, options):
        await release.wait()
        return result(content='ok')

    host._tool_host().call_tool = call_tool
    try:
        started = [host.start_tool_call({'plugin': 'builtin_tools', 'tool': 'file_read',
                                         'arguments': {'index': index}, 'config': {'load': ['file_read']}})
                   for index in range(21)]
        await until(lambda: len(host.tool_channels) == 21)
        assert all(host.get_tool_call(row['id'])['status'] == 'running' for row in started)
        release.set()
        await asyncio.gather(*(host.tool_tasks[row['id']] for row in started))
        await asyncio.sleep(0)
        assert len(host.list_tool_calls('builtin_tools', 'file_read')) == 20
    finally:
        release.set()
        await host.close()


@pytest.mark.asyncio
async def test_agent_tool_catalog_rebuilds_after_configuration_change(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    try:
        saved = host.agents_svc.save(AgentInput.model_validate(agent_body(
            plugins={'builtin_tools': {'enabled': True, 'config': {'load': ['get_time']}}})))
        await host.agent(saved['id'])
        assert 'get_time' in [tool['name'] for tool in await host.agent_tools(saved['id'])]
        host.agents_svc.save(AgentInput.model_validate(agent_body(
            plugins={'builtin_tools': {'enabled': True, 'config': {'load': ['file_read']}}})), saved['id'])
        names = [tool['name'] for tool in await host.agent_tools(saved['id'])]
        assert 'file_read' in names and 'get_time' not in names
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_real_agent_manual_call_does_not_require_or_invoke_a_model(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    saved = host.agents_svc.save(AgentInput.model_validate(agent_body(
        plugins={'builtin_tools': {'enabled': True, 'config': {'load': ['file_read']}}})))
    workspace = tmp_path / 'workspaces' / saved['id']
    workspace.mkdir(parents=True)
    (workspace / 'evidence.txt').write_text('persisted evidence', encoding='utf-8')
    try:
        started = host.start_tool_call({'plugin': 'builtin_tools', 'tool': 'file_read', 'agentId': saved['id'],
                                        'arguments': {'path': 'evidence.txt'}})
        await host.tool_tasks[started['id']]
        saved_call = host.get_tool_call(started['id'])
        assert saved_call['status'] == 'succeeded', saved_call
        assert saved_call['result']['success'] is True
        assert host.runs.query() == []
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_manual_call_does_not_treat_itself_as_a_busy_agent(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    saved = host.agents_svc.save(AgentInput.model_validate(agent_body(
        plugins={'builtin_tools': {'enabled': True, 'config': {'load': ['get_time']}}})))
    try:
        await host.agent(saved['id'])
        started = host.start_tool_call({'plugin': 'builtin_tools', 'tool': 'get_time',
                                        'agentId': saved['id'], 'arguments': {}})
        await host.tool_tasks[started['id']]
        assert host.get_tool_call(started['id'])['status'] == 'succeeded'
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_real_standalone_manual_call_authorizes_declared_capabilities(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    workspace = tmp_path / 'workspaces' / '_tools'
    workspace.mkdir(parents=True)
    (workspace / 'evidence.txt').write_text('standalone evidence', encoding='utf-8')
    try:
        started = host.start_tool_call({'plugin': 'builtin_tools', 'tool': 'file_read',
                                        'arguments': {'path': 'evidence.txt'}, 'config': {'load': ['file_read']}})
        await host.tool_tasks[started['id']]
        saved = host.get_tool_call(started['id'])
        assert saved['status'] == 'succeeded', saved
        assert saved['result']['success'] is True
        assert 'standalone evidence' in str(saved['result']['content'])
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_manual_instance_never_reuses_or_replaces_a_busy_model_instance(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    saved = host.agents_svc.save(AgentInput.model_validate(agent_body(
        plugins={'builtin_tools': {'enabled': True, 'config': {'load': ['file_read']}}})))
    try:
        normal = await host.agent(saved['id'])
        assert host.agents_svc.cache[saved['id']][3] is False
        manual = await host.agent(saved['id'], manual=True)
        assert host.agents_svc.cache[saved['id']][3] is True
        assert host.engine.find_agent(saved['id']) is manual
        with pytest.raises(ProviderError, match='不得调用模型'):
            await manual.run('model forbidden')
        with pytest.raises(ValueError, match='不能切换手动调试实例'):
            await host.agents_svc.instance(host.engine, saved['id'], FixtureModel(), True, manual=False)
        assert host.engine.find_agent(saved['id']) is manual
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_agent_tool_requires_agent_and_manual_stop_confirms_end(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    entered = asyncio.Event()
    cancelled = []

    async def waiting_call(plugin, tool, arguments, *, config, workspace, options):
        entered.set()
        await asyncio.Event().wait()

    def cancel_run(run_id, *, reason):
        cancelled.append((run_id, reason))
        row = next(row for row in host.tool_calls.items.all() if row['runId'] == run_id)
        host.tool_tasks[row['id']].cancel()

    tool_host = host._tool_host()
    tool_host.call_tool = waiting_call
    tool_host.cancel_run = cancel_run
    try:
        with pytest.raises(ValueError, match='必须指定 Agent'):
            host.start_tool_call({'plugin': 'collaboration', 'tool': 'delegate_task', 'arguments': {}})
        started = host.start_tool_call({'plugin': 'builtin_tools', 'tool': 'file_read',
                                        'arguments': {'path': 'README.md'}, 'config': {'load': ['file_read']}})
        await entered.wait()
        stopped = await host.stop_tool_call(started['id'])
        assert stopped['status'] == 'cancelled' and stopped['result']['error']['code'] == 'tool.cancelled'
        assert stopped['result']['error']['reason'] == '工具调用已停止'
        assert cancelled == [(started['runId'], 'user_stop')]
        assert host.tool_tasks == {}
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_manual_approval_is_human_initiated_without_self_check(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    setting = {'enabled': True, 'config': {
        'self_check': {'enabled': True, 'guideline': '先核实'}}}
    saved = host.agents_svc.save(AgentInput.model_validate(agent_body(
        capabilityGrants={'builtin_tools': ['file_write']}, plugins={
            'human_in_the_loop': setting,
            'builtin_tools': {'enabled': True, 'config': {'load': ['file_write']}}})))
    workspace = tmp_path / 'workspaces' / saved['id']
    workspace.mkdir(parents=True)
    try:
        started = host.start_tool_call({'plugin': 'builtin_tools', 'tool': 'file_write', 'agentId': saved['id'],
                                        'arguments': {'path': 'secret.txt', 'content': 'approval evidence'}})
        await until(lambda: host.get_tool_call(started['id']).get('approval') is not None)
        prompt = host.get_tool_call(started['id'])['approval']
        assert prompt['status'] == 'pending' and prompt['selfChecked'] is False
        answered = await host.reply_tool_call(started['id'], {'approved': True})
        assert answered['approval']['status'] == 'answered'
        assert answered['approval']['decidedBy'] == 'human' and answered['approval']['answer'] is True
        await host.tool_tasks[started['id']]
        assert host.get_tool_call(started['id'])['status'] == 'succeeded'
        assert (workspace / 'secret.txt').read_text(encoding='utf-8') == 'approval evidence'
    finally:
        await host.close()


class FakeInteraction:
    def __init__(self, *items):
        self.queue = asyncio.Queue()
        self.replies = []
        for item in items:
            self.queue.put_nowait(item)

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await self.queue.get()

    def reply_to_request(self, request_id, *, reply):
        self.replies.append((request_id, reply))


@pytest.mark.asyncio
async def test_approval_self_check_auto_bypass_and_checked_explanation(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)
    try:
        setting = {'enabled': True, 'config': {'self_check': {'enabled': True, 'guideline': '先核实'}}}
        agent = host.agents_svc.save(AgentInput.model_validate(agent_body(plugins={'human_in_the_loop': setting})))
        conv = host.create('conversation', SCOPE, agent['id'])
        conv_id = conv['id']
        key = host.key('conversation', conv_id)
        row = host.db.get('resource', key)
        row['snapshot']['meta']['approvalMode'] = 'ask'
        host.db.put('resource', key, row)
        request = {'type': 'approval_request', 'request_id': 'approval-1', 'tool_name': 'shell',
                   'arguments': {'command': 'pwd'}, 'risk_level': 'moderate', 'self_checked': False}

        channel = PromptChannel(host, key, 'run-1')
        channel.engine = FakeInteraction(request)
        await until(lambda: bool(channel.engine.replies))
        assert channel.engine.replies == [('approval-1', {'approved': False, 'decision_source': 'strategy',
                                                          'self_check_required': True})]
        assert host.snapshot('conversation', conv_id, SCOPE)['prompts'] == []
        await channel.close()

        checked = {**request, 'request_id': 'approval-2', 'self_checked': True, 'explanation': '核对工作目录后执行'}
        channel = PromptChannel(host, key, 'run-2')
        channel.engine = FakeInteraction(checked)
        await until(lambda: bool(host.snapshot('conversation', conv_id, SCOPE)['prompts']))
        prompt = host.snapshot('conversation', conv_id, SCOPE)['prompts'][0]
        assert prompt['selfChecked'] is True and prompt['explanation'] == '核对工作目录后执行'
        await channel.respond(prompt, True, None)
        assert channel.engine.replies == [('approval-2', {'approved': True, 'decision_source': 'human'})]
        await channel.close()

        row = host.db.get('resource', key)
        row['snapshot']['meta']['approvalMode'] = 'auto'
        host.db.put('resource', key, row)
        channel = PromptChannel(host, key, 'run-3')
        channel.engine = FakeInteraction({**request, 'request_id': 'approval-3'})
        await until(lambda: bool(channel.engine.replies))
        assert channel.engine.replies == [('approval-3', {'approved': True, 'decision_source': 'strategy'})]
        assert host.snapshot('conversation', conv_id, SCOPE)['prompts'][0]['status'] == 'answered'
        await channel.close()
    finally:
        await host.close()


def test_manual_tool_call_http_routes(tmp_path):
    host = HostService(tmp_path, FixtureModel(), seed=False)

    async def call_tool(plugin, tool, arguments, *, config, workspace, options):
        return result(content='http-ok')

    host._tool_host().call_tool = call_tool
    with TestClient(create_app(host)) as client:
        assert client.get('/api/plugins/tool-calls/missing').status_code == 404
        assert client.post('/api/plugins/tool-calls/missing/stop').status_code == 404
        assert client.post('/api/plugins/tool-calls', json={
            'plugin': 'builtin_tools', 'tool': 'file_read', 'arguments': {'path': 'README.md'},
            'config': {'load': ['file_read']}, 'unknown': True}).status_code == 422
        assert client.post('/api/plugins/tool-calls', json={
            'id': 'a/b', 'plugin': 'builtin_tools', 'tool': 'file_read', 'arguments': {'path': 'README.md'},
            'config': {'load': ['file_read']}}).status_code == 422
        started = client.post('/api/plugins/tool-calls', json={
            'plugin': 'builtin_tools', 'tool': 'file_read', 'arguments': {'path': 'README.md'},
            'config': {'load': ['file_read']}})
        assert started.status_code == 200, started.text
        ident = started.json()['id']
        state = client.get(f'/api/plugins/tool-calls/{ident}').json()
        assert state['status'] in ('running', 'succeeded')
        for _ in range(200):
            state = client.get(f'/api/plugins/tool-calls/{ident}').json()
            if state['status'] != 'running':
                break
            time.sleep(0.005)
        assert state['status'] == 'succeeded' and state['result']['content'] == 'http-ok'
        assert client.get('/api/plugins/builtin_tools/tools/file_read/calls').json()[0]['id'] == ident
        unknown_reply = client.post(f'/api/plugins/tool-calls/{ident}/reply',
                                    json={'approved': True, 'unknown': True})
        assert unknown_reply.status_code == 422
        assert client.post(f'/api/plugins/tool-calls/{ident}/reply', json={'approved': True}).status_code == 400
        assert client.post(f'/api/plugins/tool-calls/{ident}/stop').json()['status'] == 'succeeded'
