"""Host output must pass the frontend protocol schemas (src/core.ts): one invalid field breaks the whole page.
宿主输出必须通过前端协议 schema（src/core.ts）校验：任何一个字段不合法都会让整个页面无法打开。"""
import asyncio
import json
from pathlib import Path
import subprocess

import pytest

from server.schemas import ProviderInput
from test_sessions import SCOPE, agent, new, running, settle, snap, until

pytestmark = pytest.mark.asyncio
ROOT = Path(__file__).resolve().parent.parent


def validate(payload, tmp_path):
    path = tmp_path / 'payload.json'
    path.write_text(json.dumps(payload, ensure_ascii=False))
    result = subprocess.run(['npx', 'vite-node', 'scripts/validate-snapshots.ts', str(path)], cwd=ROOT,
                            capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr or result.stdout


async def test_every_state_passes_the_frontend_schema(host, tmp_path):
    events = []
    original = host.emit

    def record(key, kind, value):
        event = original(key, kind, value)
        events.append(event)
        return event
    host.emit = record
    a, b = agent(host, 'A'), agent(host, 'B')
    conv, target = new(host, a), new(host, b)
    caller = await running(host, conv)
    for mode, text in (('enqueue', '排队'), ('priority', '队首')):
        await host.command('conversation', conv, SCOPE, dict(type='send', mode=mode, requestId=f'c-{text}', text=text,
                                                             attachments=[]))
    att = host.upload('conversation', conv, SCOPE, 'a.txt', 'text/plain', b'x')
    await host.command('conversation', conv, SCOPE, dict(type='send', mode='enqueue', requestId='c-att', text='带附件',
                                                         attachments=[att]))
    await until(lambda: host.engine._run_control.token(caller['run_id']))
    await host.command('conversation', conv, SCOPE, dict(type='send', mode='insert', requestId='c-ins', text='插话',
                                                         attachments=[]))
    task = asyncio.create_task(host.sessions.authorize(caller, target, 'read', True))
    await until(lambda: any(p['status'] == 'pending' for p in snap(host, conv)['prompts']))
    await host.sessions.send(caller, target, '派发', 8)
    host.model.release()
    await task
    await settle(host, target)
    await until(lambda: not host.queued(f'conversation:{conv}') and snap(host, conv)['meta']['status'] == 'completed',
                20)
    await host.sessions.deliver(conv, 'notice:x:1', '后台会话「x」已完成。', target)
    host.meta(f'conversation:{conv}', autoWakeups=100)
    await host.sessions.deliver(conv, 'notice:x:2', '后台会话「x」已完成。', target)
    await host.command('conversation', conv, SCOPE, dict(type='setApprovalMode', approvalMode='full'))
    await host.command('conversation', target, SCOPE, dict(type='archive'))
    ref = host.providers.save(ProviderInput.model_validate({'name': 'P', 'baseUrl': 'http://127.0.0.1:9/v1',
                                                            'models': [{'id': 'm', 'type': 'llm'}]}))['id'] + ':m'
    messages = host.summary_messages(target, SCOPE, ref, '总结')
    assert [c async for c in host.summarize(target, ref, '总结', messages)]
    snapshots = [host.snapshot('conversation', c, SCOPE) for c in (conv, target)]
    assert snapshots[1]['meta']['summary'] and snapshots[0]['meta']['approvalMode'] == 'full'
    validate({'snapshots': snapshots, 'events': events}, tmp_path)


async def test_validator_rejects_a_null_optional_field(host, tmp_path):
    conv = new(host, agent(host, 'A'))
    bad = host.snapshot('conversation', conv, SCOPE)
    bad['queue'] = [dict(id='q', order=1, text='x', status='pending', mode='queue', attachments=None)]
    with pytest.raises(AssertionError, match='attachments'):
        validate({'snapshots': [bad], 'events': []}, tmp_path)
