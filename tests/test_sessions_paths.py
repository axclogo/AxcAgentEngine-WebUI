"""Guard, error and boundary paths of the session-operation host, edit-and-resend and run lifecycle.
会话操作宿主、编辑重发与运行生命周期的守卫、错误与边界路径。"""
import asyncio
import json
import logging

import pytest

from axc_agent_engine import LLMStreamChunk

from server.db import Database
from server.schemas import AgentInput, ProviderInput
from server.services import resources as resources_mod
from server.services import sessions as sessions_mod
from server.services.interaction import PromptChannel
from server.services.migrations import migrate
from test_sessions import SCOPE, Script, agent, new, running, say, settle, snap, until

pytestmark = pytest.mark.asyncio


def ghost(host, conv, run='r-ghost'):
    """Mark a conversation running with a run the engine does not know. / 标记为运行中但引擎没有该运行。"""
    host.meta(f'conversation:{conv}', status='running', runId=run)
    host.sessions.record_run(run, conv, sessions_mod.default_provenance())


# ---------- caller / target checks and list filters ----------
async def test_caller_and_target_checks(host):
    a = agent(host, 'A')
    conv, other = new(host, a), new(host, a)
    caller = await running(host, conv)
    s = host.sessions
    with pytest.raises(ValueError, match='调用方会话不存在'):
        await s.read({**caller, 'session_id': 'missing'}, other, None, 5)
    with pytest.raises(ValueError, match='调用方运行已结束'):
        await s.read({**caller, 'run_id': 'old'}, other, None, 5)
    with pytest.raises(ValueError, match='不能操作当前会话自身'):
        await s.read(caller, conv, None, 5)
    with pytest.raises(ValueError, match='目标会话不存在'):
        await s.read(caller, 'missing', None, 5)
    with pytest.raises(ValueError, match='level 必须是 read 或 operate'):
        await s.authorize(caller, other, 'write', True)
    host.db.remove('run_provenance', caller['run_id'])
    with pytest.raises(ValueError, match='缺少来源链记录'):
        await s.read(caller, other, None, 5)
    with pytest.raises(ValueError, match='运行缺少来源链记录'):
        s.settle('unknown-run', 'done')


async def test_list_filters_skip_simulations(host):
    a, b = agent(host, 'A'), agent(host, 'B')
    done, fresh, conv = new(host, b), new(host, b), new(host, a)
    host.model.release()
    await say(host, done, '报告一', request='f-1')
    await settle(host, done)
    host.create('simulation', SCOPE, a, definition=dict(
        name='推演', mode='discussion', objective='o', topic='t', background='', persona='', agents=[a], maxRounds=1,
        maxSteps=1, redObjective='', blueObjective=''))
    host.model.gate.clear()
    caller = await running(host, conv)

    async def listed(filters):
        return await host.sessions.list_sessions(caller, {'limit': 20, **filters})
    assert [r.session_id for r in await listed({'status': 'completed'})] == [done]
    assert [r.session_id for r in await listed({'title': '报告'})] == [done]
    cutoff = snap(host, done)['messages'][-1]['createdAt']
    assert fresh not in [r.session_id for r in await listed({'updated_after': cutoff})]
    assert all(r.session_id != conv for r in await listed({}))


# ---------- send / stop / live input ----------
async def test_send_to_starting_target_and_stop_failure(host, monkeypatch):
    a, b = agent(host, 'A'), agent(host, 'B')
    target, conv = new(host, b), new(host, a)
    caller = await running(host, conv)
    ghost(host, target)
    monkeypatch.setattr(sessions_mod, 'LIVE_INPUT_TIMEOUT', 0.1)
    assert await host.sessions.send(caller, target, '补充', 8) == {
        'accepted': False, 'message_id': '', 'reason': '目标会话正在启动，请稍后重试'}
    assert await host.sessions.stop(caller, target) == {'stopped': False, 'status': 'running'}


async def test_send_starts_a_turn_when_target_run_just_ended(host):
    a, b = agent(host, 'A'), agent(host, 'B')
    target, conv = new(host, b), new(host, a)
    caller = await running(host, conv)
    ghost(host, target)

    async def finish():
        await asyncio.sleep(0.1)
        host.meta(f'conversation:{target}', status='completed')
    finisher = asyncio.create_task(finish())
    sent = await host.sessions.send(caller, target, '新任务', 8)
    await finisher
    assert sent['accepted'] and snap(host, target)['meta']['runId'] != 'r-ghost'
    await settle(host, target)


async def test_live_input_reports_closed_when_run_ends(host, monkeypatch):
    a, b = agent(host, 'A'), agent(host, 'B')
    target, caller_conv = new(host, b), new(host, a)
    ghost(host, caller_conv)

    async def finish():
        await asyncio.sleep(0.1)
        host.meta(f'conversation:{caller_conv}', status='completed')
    finisher = asyncio.create_task(finish())
    host.model.release()
    # The caller finished while waiting: the notice starts a new turn instead. / 等待中结束：改为开启新一轮。
    assert await host.sessions.deliver(caller_conv, 'notice:t:1', '后台会话「x」已完成。', target) == 'start'
    await finisher
    await settle(host, caller_conv)
    assert snap(host, caller_conv)['meta']['autoWakeups'] == 1


async def test_active_count_ignores_finished_dispatches(host):
    a, b = agent(host, 'A'), agent(host, 'B')
    target, other, conv = new(host, b), new(host, b), new(host, a)
    caller = await running(host, conv)
    assert (await host.sessions.send(caller, target, '快速', 1))['accepted']
    await settle(host, target)
    assert (await host.sessions.send(caller, other, '第二个', 1))['accepted']  # the first one finished / 第一个已结束
    await settle(host, other)


# ---------- notices ----------
async def test_notice_for_deleted_agent_or_deleted_target(host):
    a, b = agent(host, 'A'), agent(host, 'B')
    conv, target = new(host, a), new(host, b)
    host.agents_svc.items.remove(a)
    assert await host.sessions.deliver(conv, 'notice:x:1', '通知', target) == 'hold'
    assert next(x for x in snap(host, conv)['messages'] if x['id'] == 'notice:x:1')['held']
    host.sessions.record_run('r-gone', target, sessions_mod.default_provenance())
    host.sessions.settle('r-gone', 'done')
    host.db.remove('resource', f'conversation:{target}')
    await host.sessions.run_ended(target, 'r-gone', 'done')
    assert host.sessions.run_provenance('r-gone')['notified']


# ---------- grants ----------
async def test_grants_are_per_caller_and_revoke_validates(host):
    a, b = agent(host, 'A'), agent(host, 'B')
    one, two, target = new(host, a), new(host, a), new(host, b)
    s = host.sessions
    s.put_grant(one, ('agent', b), 'read', 'granted', 'user')
    s.put_grant(two, ('session', target), 'read', 'granted', 'user')
    listed = (await host.command('conversation', one, SCOPE, dict(type='listGrants')))['grants']
    assert [(g['targetType'], g['targetTitle']) for g in listed] == [('agent', 'B')]
    for bad in ('not json', json.dumps([two, 'session', target, 'read'])):
        with pytest.raises(ValueError, match='授权记录不存在'):
            s.revoke_grant(one, bad)


async def test_prompt_channel_guards(host):
    conv = new(host, agent(host, 'A'))
    key = f'conversation:{conv}'
    channel = PromptChannel(host, key, 'r1')
    prompt, future = channel.ask(dict(kind='session_access', level='read'))
    with pytest.raises(ValueError, match='会话授权需要 choice'):
        await channel.respond(prompt, None, None, 'maybe')
    await channel.respond(prompt, None, None, 'session')
    assert await future == 'session'
    with pytest.raises(ValueError, match='该提示不存在或已处理'):
        await channel.respond(prompt, None, None, 'session')
    channel.expire(prompt['id'])  # already answered: unchanged / 已回答：不变
    channel.expire('missing')
    answered, open_prompt = prompt, channel.ask(dict(kind='session_access', level='read'))
    assert answered['id'] != open_prompt[0]['id']
    await channel.close()
    assert await open_prompt[1] == 'unavailable'
    statuses = {p['id']: p['status'] for p in snap(host, conv)['prompts']}
    assert statuses == {answered['id']: 'answered', open_prompt[0]['id']: 'expired'}


# ---------- conversation commands ----------
async def test_insert_resets_wakeups_and_turn_needs_text(host):
    conv = new(host, agent(host, 'A'))
    await running(host, conv)
    host.meta(f'conversation:{conv}', autoWakeups=3)
    await until(lambda: host.engine._run_control.token(snap(host, conv)['meta']['runId']))
    await host.command('conversation', conv, SCOPE, dict(type='send', mode='insert', requestId='i-1', text='插话',
                                                         attachments=[]))
    assert snap(host, conv)['meta']['autoWakeups'] == 0
    host.model.release()
    await settle(host, conv)
    with pytest.raises(ValueError, match='消息不能为空'):
        await host.start_turn(f'conversation:{conv}', None, resources_mod.Turn(personal=True))


async def test_fork_and_edit_rejections(host):
    conv = new(host, agent(host, 'A'))
    host.model.release()
    await say(host, conv, '一', request='x-1')
    await settle(host, conv)
    with pytest.raises(ValueError, match='分叉点不存在'):
        await host.command('conversation', conv, SCOPE, dict(type='fork', checkpointId='missing'))
    user = next(x for x in snap(host, conv)['messages'] if x['role'] == 'user')
    with pytest.raises(ValueError, match='消息不能为空'):
        await host.command('conversation', conv, SCOPE, dict(type='editMessage', messageId=user['id'], text='  ',
                                                             requestId='e', attachments=[]))


async def test_fork_without_recorded_cut(host):
    conv = new(host, agent(host, 'A'))
    host.model.release()
    await say(host, conv, '一', request='c-1')
    await settle(host, conv)
    cp = snap(host, conv)['meta']['checkpoints'][-1]['id']
    host.db.remove('cut', cp)
    branch = (await host.command('conversation', conv, SCOPE, dict(type='fork', checkpointId=cp)))['resource']['id']
    assert snap(host, branch)['messages'] == []


async def test_edit_skips_archived_branch_and_forgets_watches(host):
    a, b = agent(host, 'A'), agent(host, 'B')
    conv, target = new(host, a), new(host, b)
    host.model.release()
    for text in ('一', '二'):
        await say(host, conv, text, request=f'w-{text}')
        await settle(host, conv)
    s = snap(host, conv)
    second = next(x for x in s['messages'] if x['text'] == '二')
    host.create('simulation', SCOPE, a, definition=dict(
        name='推演', mode='discussion', objective='o', topic='t', background='', persona='', agents=[a], maxRounds=1,
        maxSteps=1, redObjective='', blueObjective=''))
    branch = (await host.command('conversation', conv, SCOPE, dict(
        type='fork', checkpointId=s['meta']['checkpoints'][-1]['id'])))['resource']['id']
    await host.command('conversation', branch, SCOPE, dict(type='archive'))
    host.db.put('session_watch', json.dumps([conv, target]), {'createdByRunId': second['runId'], 'createdAt': ''})
    host.db.put('session_watch', json.dumps([conv, 'kept']), {'createdByRunId': 'other', 'createdAt': ''})
    host.db.put('session_dispatch', json.dumps(['r-kept', conv]), {
        'targetSessionId': target, 'callerRunId': 'other', 'callerChain': [], 'kind': 'send', 'createdAt': ''})
    await host.command('conversation', conv, SCOPE, dict(type='editMessage', messageId=second['id'], text='改',
                                                         requestId='e-w', attachments=[]))
    await settle(host, conv)
    assert snap(host, branch)['meta']['archivedReason'] is None  # archived before, left as is / 原已归档，不改
    assert [json.loads(k) for k, _ in host.db.items('session_watch')] == [[conv, 'kept']]
    assert [json.loads(k) for k, _ in host.db.items('session_dispatch')] == [['r-kept', conv]]


async def test_halt_timeout_aborts_edit(host, monkeypatch):
    conv = new(host, agent(host, 'A'))
    ghost(host, conv)
    monkeypatch.setattr(resources_mod, 'HALT_TIMEOUT', 0.1)
    with pytest.raises(RuntimeError, match='会话未能在'):
        await host.halt(f'conversation:{conv}', 'someone')


# ---------- run lifecycle ----------
async def test_cancel_before_engine_starts_marks_interrupted(host, monkeypatch):
    conv = new(host, agent(host, 'A'))
    original = host.agent
    calls = []

    async def slow_agent(agent_id):
        calls.append(agent_id)
        if len(calls) > 1:  # start_turn loads once; run_chat waits here / run_chat 在此等待
            await asyncio.sleep(10)
        return await original(agent_id)
    monkeypatch.setattr(host, 'agent', slow_agent)
    await say(host, conv, '一', request='k-1')
    task = host.tasks[f'conversation:{conv}']
    await until(lambda: len(calls) > 1)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert snap(host, conv)['meta']['status'] == 'interrupted'


async def test_cancelled_displaced_run_keeps_newer_status(host, monkeypatch):
    conv = new(host, agent(host, 'A'))
    original = host.agent
    calls = []

    async def slow_agent(agent_id):
        calls.append(agent_id)
        if len(calls) == 2:
            await asyncio.sleep(10)
        return await original(agent_id)
    monkeypatch.setattr(host, 'agent', slow_agent)
    await say(host, conv, '一', request='d-1')
    task = host.tasks[f'conversation:{conv}']
    await until(lambda: len(calls) > 1)
    host.meta(f'conversation:{conv}', runId='newer', status='running')
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert snap(host, conv)['meta']['status'] == 'running'


async def test_failure_of_displaced_run_keeps_newer_status(host):
    conv = new(host, agent(host, 'A'))
    host.meta(f'conversation:{conv}', status='running', runId='newer')
    reply = resources_mod._Reply(host, f'conversation:{conv}', 'A', 'older')
    record = {'success': False, 'error': ''}
    assert host.failed(reply, record, RuntimeError('boom'), None) == 'error'
    assert snap(host, conv)['meta']['status'] == 'running' and record['error'] == 'boom'


async def test_legacy_run_without_provenance_takes_conversation_provenance(host):
    conv = new(host, agent(host, 'A'))
    m = snap(host, conv)['meta']
    metadata = host.run_metadata(m, 'legacy-run', 'user')
    assert metadata['session_provenance'] == {'depth': 0, 'chain': []}
    assert host.sessions.run_provenance('legacy-run')['sessionId'] == conv


async def test_mark_rewindable_guards(host, monkeypatch):
    conv = new(host, agent(host, 'A'))
    await host.mark_rewindable('conversation:missing', 'r')
    host.model.release()
    await say(host, conv, '一', request='m-1')
    await settle(host, conv)
    user = next(x for x in snap(host, conv)['messages'] if x['role'] == 'user')
    host.emit(f'conversation:{conv}', 'message', {**user, 'rewindable': False})
    instance = await host.agent(snap(host, conv)['meta']['agentId'])

    async def cannot(*args):
        return False
    monkeypatch.setattr(instance, 'can_rewind', cannot)
    await host.mark_rewindable(f'conversation:{conv}', user['runId'])
    assert next(x for x in snap(host, conv)['messages'] if x['id'] == user['id'])['rewindable'] is False


async def test_failed_run_task_is_logged(host, caplog):
    async def boom():
        raise RuntimeError('run task boom')
    with caplog.at_level(logging.ERROR):
        task = host.spawn('conversation:x', boom())
        await asyncio.gather(task, return_exceptions=True)
        await asyncio.sleep(0)
    assert 'run task failed' in caplog.text


async def test_mount_requires_session_service(host):
    a = agent(host, 'A')
    host.agents_svc.sessions = None
    with pytest.raises(ValueError, match='宿主未提供会话服务'):
        await host.agent(a)


# ---------- migrations ----------
async def test_v3_to_v6_migrate_old_rows(tmp_path):
    db = Database(str(tmp_path / 'old.db'))
    db.put('meta', 'schemaVersion', 2)
    db.put('agent', 'a', {'runtime': {}, 'bindings': {'graph': 'g'}})
    db.put('agent', 'b', {'runtime': {'sessionOperations': True}, 'bindings': {'graph': None}})
    db.put('resource', 'conversation:c', {'kind': 'conversation', 'snapshot': {'meta': {}, 'queue': []}})
    db.put('resource', 'simulation:s', {'kind': 'simulation', 'snapshot': {'meta': {}, 'queue': []}})
    db.put('resource', 'conversation:q', {'kind': 'conversation', 'snapshot': {'meta': {}, 'queue': [
        {'id': 'x', 'attachments': None}, {'id': 'y', 'attachments': [{'id': 'f'}]}, {'id': 'z'}]}})
    migrate(db)
    assert db.get('agent', 'a')['runtime'] == {'sessionOperations': False, 'maxWakeups': 100, 'sessionGrants': []}
    assert db.get('agent', 'a')['capabilityGrants'] == {'graph': ['graph_write', 'graph_delete']}
    assert db.get('agent', 'b')['capabilityGrants'] == {'sessions': ['session_operate']}
    meta = db.get('resource', 'conversation:c')['snapshot']['meta']
    assert meta['provenance']['depth'] == 0 and meta['autoWakeups'] == 0 and meta['editedFrom'] is None
    assert db.get('resource', 'simulation:s')['snapshot']['meta'] == {}
    assert db.get('resource', 'conversation:q')['snapshot']['queue'] == [
        {'id': 'x'}, {'id': 'y', 'attachments': [{'id': 'f'}]}, {'id': 'z'}]
    assert meta['approvalMode'] == 'auto' and meta['summary'] is None
    assert db.get('meta', 'schemaVersion') == 7
    db.close()


async def test_answer_to_live_insert_shows_after_it(host):
    """An insertion consumed mid-run moves to that point; the answer is a new message after it (also notices).
    运行中被读到的插话移到当前位置，回答另起一条显示在它之后（通知同理）。"""
    class HoldThenTool(Script):
        """First step waits, then calls a tool; the next step answers the latest user input.
        第一步等待后调用工具；下一步回答最新的用户输入。"""
        async def stream(self, messages, tools=None, **options):
            if messages[-1]['role'] != 'tool':
                yield LLMStreamChunk(content_delta='先查一下。')
                await self.gate.wait()
                yield LLMStreamChunk(tool_call_delta={'index': 0, 'id': 'call_h', 'type': 'function', 'function': {
                    'name': 'session_list', 'arguments': '{}'}}, finish_reason='tool_calls')
                return
            last = next(m for m in reversed(messages) if m['role'] == 'user')['content']
            yield LLMStreamChunk(content_delta=f'回答：{last[-6:]}')
    host.model = HoldThenTool()
    conv = new(host, agent(host, 'A'))
    await say(host, conv, '开始', request='l-1')
    await until(lambda: any(x['role'] == 'assistant' for x in snap(host, conv)['messages']))
    await host.command('conversation', conv, SCOPE, dict(type='send', mode='insert', requestId='l-2', text='插话问题',
                                                         attachments=[]))
    host.model.release()
    await settle(host, conv)
    thread = [(x['role'], x['text'][:8]) for x in snap(host, conv)['messages']]
    inserted = thread.index(('user', '插话问题'))
    assert inserted + 1 < len(thread) and thread[inserted + 1][0] == 'assistant', thread
    assert any(role == 'assistant' for role, _ in thread[:inserted]), thread


async def test_live_message_without_a_running_reply(host):
    conv = new(host, agent(host, 'A'))
    event = host.live_message(f'conversation:{conv}', '插话', '你', 'chat', ident='lm-1', runId='r')
    assert event['value']['id'] == 'lm-1' and event['value']['role'] == 'user'


# ---------- message queue (next-turn follow-ups) ----------
async def enqueue(host, conv, text, mode='enqueue', attachments=()):
    return await host.command('conversation', conv, SCOPE, dict(type='send', mode=mode, requestId=f'q-{text}', text=text,
                                                                attachments=list(attachments)))


def queued(host, conv):
    return [q['text'] for q in sorted(host.queued(f'conversation:{conv}'), key=lambda q: q['order'])]


async def test_queued_message_is_read_only_after_the_turn_finishes(host):
    conv = new(host, agent(host, 'A'))
    await running(host, conv, '#hold 第一轮')
    first = snap(host, conv)['meta']['runId']
    await enqueue(host, conv, '第二个问题')
    await enqueue(host, conv, '第三个问题')
    assert queued(host, conv) == ['第二个问题', '第三个问题']
    assert not any(x['text'] == '第二个问题' for x in snap(host, conv)['messages'])  # not in the thread yet / 尚未进入
    host.model.release()
    await until(lambda: not host.queued(f'conversation:{conv}') and snap(host, conv)['meta']['status'] == 'completed'
                and len([x for x in snap(host, conv)['messages'] if x['role'] == 'user']) == 3, 15)
    users = [x for x in snap(host, conv)['messages'] if x['role'] == 'user']
    assert [x['text'] for x in users] == ['#hold 第一轮', '第二个问题', '第三个问题']
    assert users[0]['runId'] == first and len({x['runId'] for x in users}) == 3  # one turn each / 各自一轮
    replies = [x['text'] for x in snap(host, conv)['messages'] if x['role'] == 'assistant']
    assert '第二个问题' not in replies[0] and replies[1].endswith('第二个问题') and replies[2].endswith('第三个问题')


async def test_priority_reorder_cancel_and_steer(host):
    conv = new(host, agent(host, 'A'))
    await running(host, conv, '#hold 跑')
    await until(lambda: host.engine._run_control.token(snap(host, conv)['meta']['runId']))
    for text in ('一', '二'):
        await enqueue(host, conv, text)
    await enqueue(host, conv, '急', mode='priority')
    assert queued(host, conv) == ['急', '一', '二']
    ids = {q['text']: q['id'] for q in host.queued(f'conversation:{conv}')}
    cmd = lambda **c: host.command('conversation', conv, SCOPE, c)  # noqa: E731
    await cmd(type='reorderQueue', ids=[ids['二'], ids['急'], ids['一']])
    assert queued(host, conv) == ['二', '急', '一']
    with pytest.raises(ValueError, match='队列已变化'):
        await cmd(type='reorderQueue', ids=[ids['二']])
    await cmd(type='cancelRequest', requestId=ids['一'])
    with pytest.raises(ValueError, match='不存在或已发送'):
        await cmd(type='cancelRequest', requestId=ids['一'])
    await cmd(type='steerQueued', requestId=ids['急'])
    assert queued(host, conv) == ['二']
    inserted = next(x for x in snap(host, conv)['messages'] if x['id'] == ids['急'])
    assert inserted['runId'] == snap(host, conv)['meta']['runId']  # read in the running turn / 当前轮读取
    host.model.release()
    await until(lambda: not host.queued(f'conversation:{conv}') and snap(host, conv)['meta']['status'] == 'completed', 15)
    await settle(host, conv)
    with pytest.raises(ValueError, match='动作不可用: send'):
        await enqueue(host, conv, '空闲时排队')  # enqueue only while running / 仅运行中可排队


async def test_steer_guards(host):
    conv = new(host, agent(host, 'A'))
    await running(host, conv, '#hold 跑')
    att = host.upload('conversation', conv, SCOPE, 'a.txt', 'text/plain', b'x')
    await enqueue(host, conv, '带附件', attachments=[att])
    item = host.queued(f'conversation:{conv}')[0]
    with pytest.raises(ValueError, match='暂不支持附件'):
        await host.command('conversation', conv, SCOPE, dict(type='steerQueued', requestId=item['id']))
    host.meta(f'conversation:{conv}', status='failed')
    with pytest.raises(ValueError, match='当前没有运行'):
        await host.queue_command(f'conversation:{conv}', snap(host, conv)['meta'], dict(type='steerQueued',
                                                                                         requestId=item['id']))
    host.meta(f'conversation:{conv}', status='running')
    host.model.release()


async def test_failed_or_stopped_turn_pauses_the_queue(host):
    conv = new(host, agent(host, 'A'))
    await running(host, conv, '#hold 会被停止')
    run = snap(host, conv)['meta']['runId']
    await enqueue(host, conv, '等着')
    await until(lambda: host.engine.cancel_run(run))
    await settle(host, conv)
    s = host.snapshot('conversation', conv, SCOPE)
    assert s['meta']['status'] == 'cancelled' and queued(host, conv) == ['等着']
    assert s['meta']['capabilities']['sendQueued']
    host.model.release()
    await host.command('conversation', conv, SCOPE, dict(type='sendQueued'))
    await settle(host, conv)
    assert [x['text'] for x in snap(host, conv)['messages'] if x['role'] == 'user'][-1] == '等着'
    assert not host.queued(f'conversation:{conv}')


async def test_edit_and_archive_clear_the_queue(host):
    conv = new(host, agent(host, 'A'))
    host.model.release()
    await say(host, conv, '一', request='ae-1')
    await settle(host, conv)
    user = next(x for x in snap(host, conv)['messages'] if x['role'] == 'user')
    key = f'conversation:{conv}'
    for text in ('留着', '也留着'):
        host.enqueue(key, dict(requestId=f'p-{text}', mode='enqueue'), text, [])
    await host.command('conversation', conv, SCOPE, dict(type='editMessage', messageId=user['id'], text='改',
                                                         requestId='ae-2', attachments=[]))
    await settle(host, conv)
    # Queued follow-ups came after the edited message, so the edit removes them too. / 排队消息在编辑点之后，一并删除。
    assert not host.queued(key) and not snap(host, conv)['queue']
    assert [x['text'] for x in snap(host, conv)['messages'] if x['role'] == 'user'] == ['改']
    host.enqueue(key, dict(requestId='p-3', mode='enqueue'), '归档前', [])
    await host.command('conversation', conv, SCOPE, dict(type='archive'))
    assert not host.queued(key)


# ---------- approval mode ----------
async def test_approval_mode_decides_which_tool_approvals_reach_the_user(host):
    from server.services.interaction import needs_user
    assert [needs_user('ask', r) for r in ('moderate', 'dangerous')] == [True, True]
    assert [needs_user('auto', r) for r in ('moderate', 'dangerous', 'blocked')] == [False, True, True]
    assert [needs_user('full', r) for r in ('moderate', 'blocked')] == [False, False]
    conv = new(host, agent(host, 'A'))
    key = f'conversation:{conv}'
    channel = PromptChannel(host, key, 'r1')
    request = dict(type='request', tool_name='shell', arguments={'command': 'rm x'})
    answers = []
    put = channel.approval.put

    async def spy(item):
        if item.get('type') == 'response':
            answers.append(item)
        await put(item)
    channel.approval.put = spy
    await channel.approval.put({**request, 'request_id': 'q1', 'risk_level': 'moderate'})  # auto: approved
    await until(lambda: answers)
    assert answers[0] == {'type': 'response', 'request_id': 'q1', 'approved': True}
    assert not snap(host, conv)['prompts']
    host.meta(key, approvalMode='ask')
    await channel.approval.put({**request, 'request_id': 'q2', 'risk_level': 'moderate'})
    await until(lambda: any(p['id'] == 'q2' for p in snap(host, conv)['prompts']))
    await channel.close()


async def test_full_access_skips_session_consent_but_not_a_denial(host):
    a, b = agent(host, 'A'), agent(host, 'B')
    t1, t2, conv = new(host, b), new(host, b), new(host, a)
    caller = await running(host, conv)
    host.sessions.put_grant(conv, ('session', t2), 'read', 'denied', 'user')
    await host.command('conversation', conv, SCOPE, dict(type='setApprovalMode', approvalMode='full'))
    assert await host.sessions.authorize(caller, t1, 'operate', True) == 'granted'
    assert await host.sessions.authorize(caller, t2, 'read', True) == 'denied'
    assert host.sessions.grants(conv)[0]['targetId'] == t2  # nothing stored for t1 / t1 不写记录


async def test_approval_mode_needs_an_asking_agent(host):
    quiet = new(host, agent(host, 'Q', sessions=False))
    assert not host.snapshot('conversation', quiet, SCOPE)['meta']['capabilities']['approvalMode']
    with pytest.raises(ValueError, match='动作不可用'):
        await host.command('conversation', quiet, SCOPE, dict(type='setApprovalMode', approvalMode='ask'))
    m = host.snapshot('conversation', new(host, agent(host, 'S')), SCOPE)['meta']
    assert m['approvalMode'] == 'auto' and m['capabilities']['approvalMode']
    hitl = AgentInput.model_validate({'name': 'H', 'models': {}, 'plugins': {}, 'bindings': {},
                                      'runtime': {'humanInTheLoop': True}})
    row = host.agents_svc.save(hitl)
    assert host.agents_svc.render(row, row['id'], host.test_path)['plugins']['human_in_the_loop']['risk_threshold'] == 'moderate'


# ---------- archived-conversation summary ----------
async def test_summary_validation(host):
    conv = new(host, agent(host, 'A'))
    with pytest.raises(ValueError, match='只能为已归档'):
        host.summary_messages(conv, SCOPE, 'p:m', '总结')
    await host.command('conversation', conv, SCOPE, dict(type='archive'))
    with pytest.raises(ValueError, match='提示词不能为空'):
        host.summary_messages(conv, SCOPE, 'p:m', '  ')
    with pytest.raises(ValueError, match='模型不可用'):
        host.summary_messages(conv, SCOPE, 'missing:m', '总结')
    provider = provider_ref(host)
    with pytest.raises(ValueError, match='没有可总结的内容'):
        host.summary_messages(conv, SCOPE, provider, '总结')


def provider_ref(host, kind='llm'):
    p = host.providers.save(ProviderInput.model_validate({'name': f'P{kind}', 'baseUrl': 'http://127.0.0.1:9/v1',
                                                            'apiKey': 'k', 'models': [{'id': 'm', 'type': kind}]}))
    return f"{p['id']}:m"


async def test_summary_streams_and_is_stored(host, monkeypatch):
    conv = new(host, agent(host, 'A'))
    host.model.release()
    await say(host, conv, '讨论内容', request='s-1')
    await settle(host, conv)
    await host.command('conversation', conv, SCOPE, dict(type='archive'))
    with pytest.raises(ValueError, match='模型不可用'):
        host.summary_messages(conv, SCOPE, provider_ref(host, 'embedding'), '总结')
    ref = provider_ref(host)
    messages = host.summary_messages(conv, SCOPE, ref, '请总结')
    assert messages[0] == {'role': 'system', 'content': '请总结'} and '用户：讨论内容' in messages[1]['content']
    closed = []

    class Client:
        async def stream(self, messages):
            for text in ('摘', '', '要'):
                yield LLMStreamChunk(content_delta=text)

        async def close(self):
            closed.append(True)
    monkeypatch.setattr(resources_mod, 'openai_client', lambda *args: Client())
    host.model = None  # use the provider's model, not the shared override / 使用提供商模型
    chunks = [c async for c in host.summarize(conv, ref, '请总结', messages)]
    assert chunks == ['摘', '要'] and closed == [True]
    summary = snap(host, conv)['meta']['summary']
    assert summary['text'] == '摘要' and summary['model'] == ref and summary['prompt'] == '请总结'
    host.model = Script()


async def test_branch_messages_continue_after_the_copied_ones(host):
    conv = new(host, agent(host, 'A'))
    host.model.release()
    for text in ('一', '二'):
        await say(host, conv, text, request=f'o-{text}')
        await settle(host, conv)
    cp = snap(host, conv)['meta']['checkpoints'][-1]['id']
    branch = (await host.command('conversation', conv, SCOPE, dict(type='fork', checkpointId=cp)))['resource']['id']
    await say(host, branch, '分支里的新问题', request='o-3')
    await settle(host, branch)
    texts = [x['text'][:7] for x in sorted(snap(host, branch)['messages'], key=lambda x: x['order'])]
    assert texts[:4] == ['一', 'echo:一', '二', 'echo:二'] and texts[4] == '分支里的新问题', texts


async def test_failed_turn_keeps_queued_message_until_explicit_send(host, monkeypatch):
    async def fail_after_release(messages, tools=None, **options):
        await host.model.gate.wait()
        raise RuntimeError('验收用模型失败')
        yield LLMStreamChunk()
    original = host.model.stream
    monkeypatch.setattr(host.model, 'stream', fail_after_release)
    conv = new(host, agent(host, '队列失败验收'))
    await running(host, conv)
    await enqueue(host, conv, '失败后保留')
    host.model.release()
    await settle(host, conv)
    state = host.snapshot('conversation', conv, SCOPE)
    assert state['meta']['status'] == 'failed'
    assert queued(host, conv) == ['失败后保留']
    assert state['meta']['capabilities']['sendQueued']
    assert not any(m['text'] == '失败后保留' for m in state['messages'])
    monkeypatch.setattr(host.model, 'stream', original)
    await host.command('conversation', conv, SCOPE, dict(type='sendQueued'))
    await settle(host, conv)
    assert queued(host, conv) == []
    assert snap(host, conv)['meta']['status'] == 'completed'


async def test_fork_seq_orders_new_messages_after_copied_history(host):
    conv = new(host, agent(host, '分支水位验收'))
    host.model.release()
    await say(host, conv, '父会话内容')
    await settle(host, conv)
    checkpoint = snap(host, conv)['meta']['checkpoints'][-1]['id']
    result = await host.command('conversation', conv, SCOPE, dict(type='fork', checkpointId=checkpoint))
    child = result['resource']['id']
    before = snap(host, child)
    copied_max = max(m['order'] for m in before['messages'])
    assert before['seq'] == copied_max + 1  # The fork emits one meta event. / 分叉再发送一个 meta 事件。
    await say(host, child, '分支新内容')
    await settle(host, child)
    new_message = next(m for m in snap(host, child)['messages'] if m['text'] == '分支新内容')
    assert new_message['order'] > copied_max


async def test_command_receipts_only_dedupe_creating_commands(host, monkeypatch):
    conv = new(host, agent(host, '回执验收'))
    calls = []
    async def execute(key, row, scope, command):
        calls.append(command['type'])
        return {'call': len(calls)}
    monkeypatch.setattr(host, 'execute', execute)
    monkeypatch.setattr(host, 'capabilities', lambda *args: dict.fromkeys(
        ('send', 'interview', 'editMessage', 'cancelRequest', 'stop'), True))
    for action in ('send', 'interview', 'editMessage', 'cancelRequest', 'steerQueued', 'stop'):
        calls.clear()
        command = dict(type=action, mode='send', requestId=action)
        await host.command('conversation', conv, SCOPE, command)
        await host.command('conversation', conv, SCOPE, command)
        assert calls == [action] * (1 if action in ('send', 'interview', 'editMessage') else 2)


async def test_runtime_limits_default_to_500_rounds_and_100_wakeups():
    runtime = AgentInput.model_validate({'name': '默认限制', 'runtime': {}, 'models': {},
                                        'plugins': {}, 'bindings': {}}).dump()['runtime']
    assert runtime['maxRounds'] == 500 and runtime['maxWakeups'] == 100
