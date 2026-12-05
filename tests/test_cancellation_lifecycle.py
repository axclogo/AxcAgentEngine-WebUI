"""Host cancellation must stop owned work before acknowledging completion. / 宿主确认停止前须收拢拥有的执行。"""
import asyncio
import threading

import pytest
from server.models import FixtureModel
from server.schemas import AgentInput
from server.services.resources import HostService
from test_studio import agent_body
from test_engine_host import definition

LOCAL = {'key': 'local'}


class WaitingModel(FixtureModel):
    def __init__(self):
        self.started = asyncio.Event()
        self.cleaning = asyncio.Event()
        self.release = asyncio.Event()
        self.active = False
        self.closed = False
        self.failure = None

    async def stream(self, *args, **kwargs):
        self.active = True
        try:
            self.started.set()
            await asyncio.Event().wait()
            yield
        finally:
            self.cleaning.set()
            await self.release.wait()
            self.active = False
            if self.failure:
                raise self.failure

    async def close(self):
        assert not self.active
        self.closed = True


async def simulation(host):
    await host.recover()
    agents = [host.agents_svc.save(AgentInput.model_validate(agent_body(name)))['id'] for name in ('甲', '乙')]
    meta = host.create('simulation', LOCAL, definition={**definition('group_chat'), 'agents': agents})
    await host.command('simulation', meta['id'], LOCAL, {'type': 'start'})
    return meta['id']


@pytest.mark.asyncio
async def test_simulation_stop_joins_execution_before_close_and_preserves_restart(tmp_path):
    model = WaitingModel()
    host = HostService(tmp_path, model)
    stopping = None
    try:
        ident = await simulation(host)
        await asyncio.wait_for(model.started.wait(), 5)
        stopping = asyncio.create_task(host.command('simulation', ident, LOCAL, {'type': 'stop'}))
        await asyncio.wait_for(model.cleaning.wait(), 1)
        assert not stopping.done() and model.active and not model.closed
        model.release.set()
        await asyncio.wait_for(stopping, 5)
        assert not model.active
        assert host.snapshot('simulation', ident, LOCAL)['meta']['status'] == 'cancelled'
        records = await host.host_tasks.records()
        assert len(records) == 1
        record = records[0]
        assert record.status == 'blocked' and record.cancellation_requested
        assert record.attempts[-1].settlement == 'outcome_unknown'
        assert record.attempts[-1].reconciliation_required
    finally:
        model.release.set()
        if stopping:
            await asyncio.gather(stopping, return_exceptions=True)
        await host.close()
    assert model.closed
    reopened = HostService(tmp_path, FixtureModel())
    try:
        await reopened.recover()
        saved = await reopened.engine.tasks.get_task(record.contract.task_id)
        assert saved == record
        assert reopened.snapshot('simulation', ident, LOCAL)['meta']['status'] == 'cancelled'
    finally:
        await reopened.close()


@pytest.mark.asyncio
async def test_simulation_stop_reports_model_cleanup_failure(tmp_path):
    model = WaitingModel()
    model.failure = OSError('模型清理失败，效果需要核对')
    host = HostService(tmp_path, model)
    try:
        ident = await simulation(host)
        await asyncio.wait_for(model.started.wait(), 5)
        stopping = asyncio.create_task(host.command('simulation', ident, LOCAL, {'type': 'stop'}))
        await asyncio.wait_for(model.cleaning.wait(), 5)
        model.release.set()
        with pytest.raises(OSError, match='模型清理失败'):
            await stopping
        state = host.snapshot('simulation', ident, LOCAL)
        assert state['meta']['status'] == 'failed'
        assert '模型清理失败' in str(state['messages'])
        record, = await host.host_tasks.records()
        assert record.status == 'blocked' and record.attempts[-1].reconciliation_required
        assert not model.active and not model.closed
    finally:
        model.release.set()
        await host.close()
    reopened = HostService(tmp_path, FixtureModel())
    try:
        await reopened.recover()
        saved = await reopened.engine.tasks.get_task(record.contract.task_id)
        assert saved == record and '模型清理失败' in saved.attempts[-1].error
    finally:
        await reopened.close()


@pytest.mark.asyncio
async def test_close_waits_for_simulation_cleanup_and_preserves_unknown_outcome(tmp_path):
    model = WaitingModel()
    host = HostService(tmp_path, model)
    ident = await simulation(host)
    await asyncio.wait_for(model.started.wait(), 5)
    closing = asyncio.create_task(host.close())
    try:
        await asyncio.wait_for(model.cleaning.wait(), 5)
        assert not closing.done() and model.active and not model.closed
    finally:
        model.release.set()
        await asyncio.wait_for(closing, 5)
    assert not model.active and model.closed
    await host.close()
    reopened = HostService(tmp_path, FixtureModel())
    try:
        await reopened.recover()
        record, = await reopened.host_tasks.records()
        assert record.status == 'blocked' and record.cancellation_requested
        assert record.attempts[-1].reconciliation_required
        assert record.attempts[-1].settlement == 'outcome_unknown'
        assert reopened.snapshot('simulation', ident, LOCAL)['meta']['status'] == 'cancelled'
    finally:
        await reopened.close()


@pytest.mark.asyncio
async def test_shutdown_does_not_interrupt_an_in_progress_stop(tmp_path):
    model = WaitingModel()
    host = HostService(tmp_path, model)
    ident = await simulation(host)
    await asyncio.wait_for(model.started.wait(), 5)
    stopping = asyncio.create_task(host.command('simulation', ident, LOCAL, {'type': 'stop'}))
    await asyncio.wait_for(model.cleaning.wait(), 5)
    closing = asyncio.create_task(host.close())
    try:
        await asyncio.sleep(0)
        assert not closing.done() and not stopping.done() and not model.closed
    finally:
        model.release.set()
        await asyncio.wait_for(asyncio.gather(stopping, closing), 5)
    assert model.closed and not model.active
    reopened = HostService(tmp_path, FixtureModel())
    try:
        await reopened.recover()
        assert reopened.snapshot('simulation', ident, LOCAL)['meta']['status'] == 'cancelled'
        record, = await reopened.host_tasks.records()
        assert record.cancellation_requested and record.attempts[-1].reconciliation_required
    finally:
        await reopened.close()


class HttpModel(WaitingModel):
    def __init__(self):
        super().__init__()
        self.started, self.cleaning, self.release = (threading.Event() for _ in range(3))

    async def stream(self, *args, **kwargs):
        self.active = True
        try:
            self.started.set()
            await asyncio.Event().wait()
            yield
        finally:
            self.cleaning.set()
            while not self.release.is_set():
                await asyncio.sleep(0.01)
            self.active = False


def test_http_simulation_stop_shutdown_and_restart(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from fastapi.testclient import TestClient
    from server.app import create_app

    model = HttpModel()
    host = HostService(tmp_path, model)
    with TestClient(create_app(host)) as client:
        agents = [client.post('/api/agents', json=agent_body(name)).json()['id'] for name in ('甲', '乙')]
        response = client.post('/api/simulation', json={'scope': LOCAL,
            'definition': {**definition('group_chat'), 'agents': agents}})
        assert response.status_code == 200, response.text
        ident = response.json()['id']
        route = f'/api/simulation/{ident}?scope=%7B%22key%22%3A%22local%22%7D'
        assert client.post(route, json={'type': 'start'}).status_code == 200
        assert model.started.wait(5)
        assert client.post(route, json={'type': 'pause'}).status_code == 200
        assert client.post(route, json={'type': 'resume'}).status_code == 200
        with ThreadPoolExecutor() as pool:
            stopped = pool.submit(client.post, route, json={'type': 'stop'})
            try:
                assert model.cleaning.wait(5)
                assert not stopped.done() and model.active
            finally:
                model.release.set()
            result = stopped.result(5)
        assert result.status_code == 200, result.text
        assert client.get(route).json()['meta']['status'] == 'cancelled'
        record, = client.portal.call(host.host_tasks.records)
        assert record.status == 'blocked' and record.attempts[-1].reconciliation_required
    assert model.closed and not model.active
    restarted = HostService(tmp_path, FixtureModel())
    with TestClient(create_app(restarted)) as client:
        assert client.get(route).json()['meta']['status'] == 'cancelled'
        saved = client.portal.call(restarted.engine.tasks.get_task, record.contract.task_id)
        assert saved == record


@pytest.mark.asyncio
async def test_stop_during_pending_authority_transaction(tmp_path, monkeypatch):
    """Delay an actual engine authority transaction, without changing its result. / 延迟真实权限事务，不改写其结果。"""
    host = HostService(tmp_path, FixtureModel())
    entered, release = asyncio.Event(), asyncio.Event()
    original = host.host_tasks.store.transact

    async def transact(scope, operation):
        if operation.__name__ != 'authority' or entered.is_set():
            return await original(scope, operation)
        async def delayed():
            entered.set()
            await release.wait()
            return await original(scope, operation)
        pending = asyncio.create_task(delayed())
        try:
            return await asyncio.shield(pending)
        except asyncio.CancelledError:
            await pending
            raise

    monkeypatch.setattr(host.host_tasks.store, 'transact', transact)
    stopping = None
    try:
        ident = await simulation(host)
        await asyncio.wait_for(entered.wait(), 5)
        stopping = asyncio.create_task(host.command('simulation', ident, LOCAL, {'type': 'stop'}))
        async with asyncio.timeout(5):
            while not (await host.host_tasks.records())[0].cancellation_requested:
                await asyncio.sleep(0)
        release.set()
        await stopping
        assert host.snapshot('simulation', ident, LOCAL)['meta']['status'] == 'cancelled'
    finally:
        release.set()
        if stopping:
            await asyncio.gather(stopping, return_exceptions=True)
        await host.close()


@pytest.mark.asyncio
async def test_close_failure_retains_borrowed_model_until_retry(tmp_path):
    model = WaitingModel()
    model.failure = OSError('关闭时模型清理失败')
    host = HostService(tmp_path, model)
    await simulation(host)
    await asyncio.wait_for(model.started.wait(), 5)
    closing = asyncio.create_task(host.close())
    await asyncio.wait_for(model.cleaning.wait(), 5)
    model.release.set()
    with pytest.raises(ExceptionGroup):
        await closing
    assert not model.active and not model.closed and not host.closed
    await host.close()
    assert model.closed and host.closed
    reopened = HostService(tmp_path, FixtureModel())
    try:
        await reopened.recover()
        record, = await reopened.host_tasks.records()
        assert record.status == 'blocked' and record.attempts[-1].reconciliation_required
        assert '关闭时模型清理失败' in record.attempts[-1].error
    finally:
        await reopened.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('failure,shutdown', [(False, False), (True, False), (False, True)])
async def test_conversation_stop_waits_for_model_cleanup(tmp_path, failure, shutdown):
    model = WaitingModel()
    model.failure = OSError('聊天清理失败') if failure else None
    host = HostService(tmp_path, model)
    stopping = closing = repeated = None
    try:
        agent = host.agents_svc.save(AgentInput.model_validate(agent_body('聊天停止')))
        ident = host.create('conversation', LOCAL, agent['id'])['id']
        await host.command('conversation', ident, LOCAL, dict(type='send', mode='send', requestId='message',
                                                             text='等待清理', attachments=[]))
        await asyncio.wait_for(model.started.wait(), 5)
        stopping = asyncio.create_task(host.command('conversation', ident, LOCAL, {'type': 'stop'}))
        await asyncio.wait_for(model.cleaning.wait(), 5)
        assert not stopping.done() and model.active
        repeated = asyncio.create_task(host.command('conversation', ident, LOCAL, {'type': 'stop'}))
        await asyncio.sleep(.02)
        assert not repeated.done() and model.active
        if shutdown:
            closing = asyncio.create_task(host.close())
            await asyncio.sleep(.02)
            assert not closing.done() and model.active and not model.closed
        model.release.set()
        await asyncio.wait_for(asyncio.gather(stopping, repeated), 5)
        assert not model.active
        if closing:
            await asyncio.wait_for(closing, 5)
        else:
            state = host.snapshot('conversation', ident, LOCAL)
            assert state['meta']['status'] == ('failed' if failure else 'cancelled')
            if failure:
                assert '聊天清理失败' in str(state)

    finally:
        model.release.set()
        if stopping:
            await asyncio.gather(stopping, return_exceptions=True)
        if repeated:
            await asyncio.gather(repeated, return_exceptions=True)
        if closing:
            await asyncio.gather(closing, return_exceptions=True)
        await host.close()
    assert model.closed


@pytest.mark.asyncio
async def test_conversation_stop_before_stream_registration(tmp_path):
    model = WaitingModel()
    host = HostService(tmp_path, model)
    try:
        agent = host.agents_svc.save(AgentInput.model_validate(agent_body('立即停止')))
        ident = host.create('conversation', LOCAL, agent['id'])['id']
        await host.command('conversation', ident, LOCAL, dict(type='send', mode='send', requestId='message',
                                                             text='立即停止', attachments=[]))
        await host.command('conversation', ident, LOCAL, {'type': 'stop'})
        assert not model.started.is_set()
        assert host.snapshot('conversation', ident, LOCAL)['meta']['status'] == 'cancelled'
        run = host.snapshot('conversation', ident, LOCAL)['meta']['runId']
        assert host.sessions.run_record(run)['settled'] == 'cancelled'
    finally:
        model.release.set()
        await host.close()


async def conversation(host):
    agent = host.agents_svc.save(AgentInput.model_validate(agent_body('聊天清理')))
    ident = host.create('conversation', LOCAL, agent['id'])['id']
    await host.command('conversation', ident, LOCAL, dict(type='send', mode='send', requestId='first',
                                                         text='等待清理', attachments=[]))
    return ident


@pytest.mark.asyncio
async def test_conversation_close_then_stop_does_not_interrupt_cleanup(tmp_path):
    model = WaitingModel()
    host = HostService(tmp_path, model)
    closing = stopping = None
    try:
        ident = await conversation(host)
        await asyncio.wait_for(model.started.wait(), 5)
        closing = asyncio.create_task(host.close())
        await asyncio.wait_for(model.cleaning.wait(), 5)
        stopping = asyncio.create_task(host.command('conversation', ident, LOCAL, {'type': 'stop'}))
        await asyncio.sleep(.02)
        assert not closing.done() and not stopping.done() and model.active
        model.release.set()
        await asyncio.wait_for(asyncio.gather(closing, stopping), 5)
        assert not model.active and model.closed
    finally:
        model.release.set()
        await asyncio.gather(*(t for t in (closing, stopping) if t), return_exceptions=True)
        await host.close()


@pytest.mark.asyncio
async def test_cancel_in_stream_body_closes_iterator_before_host_resources(tmp_path, monkeypatch):
    from axc_agent_engine.host import LLMStreamChunk

    class StreamingModel(WaitingModel):
        async def stream(self, *args, **kwargs):
            self.active = True
            self.started.set()
            try:
                yield LLMStreamChunk(content_delta='开始')
                await asyncio.Event().wait()
            finally:
                self.cleaning.set()
                await self.release.wait()
                self.active = False

    model = StreamingModel()
    host = HostService(tmp_path, model)
    checkpoint = host.sync_checkpoints
    close_run = host.close_run
    body = asyncio.Event()

    async def hold_body(*args, **kwargs):
        if model.active:
            body.set()
            await asyncio.Event().wait()
        await checkpoint(*args, **kwargs)

    async def close_resources(*args, **kwargs):
        assert not model.active, 'stream must close before host run resources'
        await close_run(*args, **kwargs)

    monkeypatch.setattr(host, 'sync_checkpoints', hold_body)
    monkeypatch.setattr(host, 'close_run', close_resources)
    closing = None
    try:
        await conversation(host)
        await asyncio.wait_for(body.wait(), 5)
        closing = asyncio.create_task(host.close())
        await asyncio.wait_for(model.cleaning.wait(), 5)
        assert not closing.done() and model.active
        model.release.set()
        await asyncio.wait_for(closing, 5)
        assert not model.active and model.closed
    finally:
        model.release.set()
        if closing:
            await asyncio.gather(closing, return_exceptions=True)
        await host.close()


@pytest.mark.asyncio
async def test_old_stop_cannot_settle_new_conversation_run(tmp_path, monkeypatch):
    model = WaitingModel()
    host = HostService(tmp_path, model)
    original = host.sessions.settled
    tail, release = asyncio.Event(), asyncio.Event()

    async def hold_tail(*args, **kwargs):
        await original(*args, **kwargs)
        if not tail.is_set():
            tail.set()
            await release.wait()

    monkeypatch.setattr(host.sessions, 'settled', hold_tail)
    stopping = None
    try:
        ident = await conversation(host)
        await asyncio.wait_for(model.started.wait(), 5)
        stopping = asyncio.create_task(host.command('conversation', ident, LOCAL, {'type': 'stop'}))
        await asyncio.wait_for(model.cleaning.wait(), 5)
        model.release.set()
        await asyncio.wait_for(tail.wait(), 5)
        old_run = host.snapshot('conversation', ident, LOCAL)['meta']['runId']
        await host.command('conversation', ident, LOCAL, dict(type='send', mode='send', requestId='second',
                                                             text='新一轮', attachments=[]))
        new_run = host.snapshot('conversation', ident, LOCAL)['meta']['runId']
        assert new_run != old_run
        release.set()
        await asyncio.wait_for(stopping, 5)
        meta = host.snapshot('conversation', ident, LOCAL)['meta']
        assert meta['runId'] == new_run and meta['status'] == 'running'
    finally:
        release.set()
        model.release.set()
        if stopping:
            await asyncio.gather(stopping, return_exceptions=True)
        await host.close()
