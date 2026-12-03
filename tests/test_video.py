"""Video work mode over HTTP with the real engine and a deterministic model: one shared project, one edit service,
one undo history for the UI and Agents. Media files, rendering and Twick are not covered here.
视频模式 HTTP 验收（真实引擎 + 确定性模型）：界面与 Agent 共用一个项目、一个编辑服务、一条撤销历史。
不覆盖媒体文件、渲染和 Twick。"""
import json
import pytest
from fastapi.testclient import TestClient
from axc_agent_engine.host import LLMStreamChunk
from server.app import create_app
from server.models import FixtureModel
from server.services.resources import HostService
from test_studio import chat

ASSET = {'id': 'source', 'kind': 'video', 'path': 'source.mp4', 'sha256': '0' * 64, 'source': 'host'}


class Editor(FixtureModel):
    """Submits ``command`` through video_editing_apply once, then answers. / 调一次编辑工具后作答。"""
    command = None

    async def stream(self, messages, tools=None, **options):
        if self.command is None or any(m.get('role') == 'tool' for m in messages):
            async for chunk in super().stream(messages, tools, **options):
                yield chunk
            return
        yield LLMStreamChunk(tool_call_delta={'index': 0, 'id': 'call_1', 'type': 'function', 'function': {
            'name': 'video_editing_apply', 'arguments': json.dumps(self.command)}}, finish_reason='tool_calls')


@pytest.fixture
def model():
    return Editor()


@pytest.fixture
def client(tmp_path, model, monkeypatch):
    monkeypatch.setenv('AXC_SECRET_KEY', 'suqzeVCj3y0XqPUlSGllxZTTFFdHAQX49Qh3-MuKHMs=')
    with TestClient(create_app(HostService(tmp_path, model, seed=False))) as c:
        yield c


def project(client):
    return client.post('/api/video/projects', json={'title': '短片'}).json()


def state(client, ident):
    return client.get(f'/api/video/projects/{ident}/state').json()


def edit(client, ident, command_id, revision, patch=None, **fields):
    body = {'protocol': 'axc.video.edit/1', 'command_id': command_id, 'project_id': ident,
            'expected_revision': revision, 'actor': fields.pop('actor', 'human'), 'action': fields.pop('action', 'apply'),
            **({'patch': patch} if patch is not None else {}), **fields}
    return client.post(f'/api/video/projects/{ident}/edits', json=body)


def setup_timeline(client, ident):
    """Asset, two video tracks and a first clip in one batch. / 一批写入素材、两条视频轨和首个片段。"""
    timeline = {'duration': 10, 'tracks': [{'id': 'V1', 'kind': 'video'}, {'id': 'V2', 'kind': 'video', 'order': 1}],
                'clips': [{'id': 'C1', 'track_id': 'V1', 'kind': 'video', 'source': 'source', 'start': 0, 'duration': 10}]}
    response = edit(client, ident, 'setup', 1, [{'op': 'add', 'path': '/assets/-', 'value': ASSET},
                                                {'op': 'replace', 'path': '/edit_timeline', 'value': timeline}])
    assert response.status_code == 200, response.text
    return response.json()


def test_protocol_and_first_save(client):
    protocol = client.get('/api/video/protocol').json()
    assert protocol['protocol'] == 'axc.video.edit/1' and 'test' in protocol['patch_operations']
    created = project(client)
    assert [p['id'] for p in client.get('/api/video/projects').json()] == [created['id']]
    current = state(client, created['id'])
    assert current['current']['number'] == 1 and current['undo_command_id'] is None
    assert client.get('/api/video/projects/nope/state').status_code == 404


def test_clip_5_to_12_muted_on_v2_at_20(client):
    ident = project(client)['id']
    setup_timeline(client, ident)
    clip = {'id': 'C2', 'track_id': 'V2', 'kind': 'video', 'source': 'source', 'source_start': 5, 'duration': 7,
            'speed': 1, 'volume': 0, 'start': 20}
    receipt = edit(client, ident, 'place', 2, [{'op': 'test', 'path': '/edit_timeline/tracks/1/id', 'value': 'V2'},
                                              {'op': 'add', 'path': '/edit_timeline/clips/-', 'value': clip},
                                              {'op': 'replace', 'path': '/edit_timeline/duration', 'value': 27}]).json()
    assert receipt['base_revision'] == 2 and receipt['revision'] == 3
    timeline = state(client, ident)['current']['project']['edit_timeline']
    placed = next(c for c in timeline['clips'] if c['id'] == 'C2')
    assert (placed['source_start'], placed['duration'], placed['volume'], placed['start']) == (5, 7, 0, 20)
    assert timeline['duration'] >= 27


def test_partly_invalid_batch_writes_nothing(client):
    ident = project(client)['id']
    setup_timeline(client, ident)
    before = state(client, ident)
    bad = edit(client, ident, 'bad', 2, [{'op': 'replace', 'path': '/title', 'value': '新名'},
                                        {'op': 'replace', 'path': '/edit_timeline/clips/0/source', 'value': 'missing'}])
    assert bad.status_code == 400
    assert state(client, ident) == before


def test_shared_undo_redo_never_skips_a_later_human_edit(client, model):
    ident = project(client)['id']
    setup_timeline(client, ident)
    agent = client.post('/api/agents', json={
        'name': '剪辑', 'strategy': 'react', 'runtime': {}, 'models': {},
        'plugins': {'video_editing': {'enabled': True, 'config': {}}},
        'capabilityGrants': {'video_editing': ['video_project_read', 'video_project_write']},
        'bindings': {'skills': [], 'knowledge': [], 'graph': None}}).json()
    model.command = {'command_id': 'agent-title', 'project_id': ident, 'expected_revision': 2, 'actor': 'agent',
                     'action': 'apply', 'patch': [{'op': 'replace', 'path': '/title', 'value': 'Agent 改名'}]}
    _, conversation = chat(client, agent['id'], '把标题改成 Agent 改名')
    assert conversation['meta']['status'] == 'completed'
    after_agent = state(client, ident)
    assert after_agent['current']['project']['title'] == 'Agent 改名'
    assert after_agent['undo_command_id'] == 'agent-title'
    # The receipt the Agent committed is in the shared history. / Agent 提交的回执进入共享历史。
    assert [r['command_id'] for r in client.get(f'/api/video/projects/{ident}/history').json()] == ['setup', 'agent-title']
    edit(client, ident, 'human-duration', 3, [{'op': 'replace', 'path': '/edit_timeline/duration', 'value': 12}])
    # Undoing the older Agent step directly would skip the human edit. / 直接撤销较早的 Agent 步骤会越过人工修改。
    skipped = edit(client, ident, 'undo-agent', 4, action='undo', target_command_id='agent-title')
    assert skipped.status_code == 409
    undo = state(client, ident)['undo_command_id']
    assert undo == 'human-duration'
    edit(client, ident, 'undo-1', 4, action='undo', target_command_id=undo)
    current = state(client, ident)
    assert current['current']['project']['edit_timeline']['duration'] == 10
    assert current['redo_command_id'] == 'human-duration'
    edit(client, ident, 'redo-1', 5, action='redo', target_command_id='human-duration')
    assert state(client, ident)['current']['project']['edit_timeline']['duration'] == 12
    # A new apply clears redo. / 新 apply 清空重做。
    edit(client, ident, 'undo-2', 6, action='undo', target_command_id='human-duration')
    edit(client, ident, 'retitle', 7, [{'op': 'replace', 'path': '/title', 'value': '人工'}])
    assert state(client, ident)['redo_command_id'] is None


def test_conflicts_replays_and_lost_responses(client):
    ident = project(client)['id']
    setup_timeline(client, ident)
    rename = [{'op': 'replace', 'path': '/title', 'value': 'A'}]
    first = edit(client, ident, 'rename', 2, rename).json()
    # Lost response: resend the same command, get the original receipt, nothing written twice.
    # 响应丢失：重发原命令，返回原回执，不重复写入。
    assert edit(client, ident, 'rename', 2, rename).json() == first
    assert state(client, ident)['current']['number'] == 3
    assert edit(client, ident, 'rename', 2, [{'op': 'replace', 'path': '/title', 'value': 'B'}]).status_code == 409
    assert edit(client, ident, 'stale', 2, [{'op': 'replace', 'path': '/title', 'value': 'C'}]).status_code == 409
    mismatch = edit(client, ident, 'other', 3, rename)
    assert mismatch.status_code == 400  # no-op change is rejected / 无实际变化的命令被拒绝
    wrong_project = client.post(f'/api/video/projects/{ident}/edits', json={
        'command_id': 'x', 'project_id': 'elsewhere', 'expected_revision': 3, 'actor': 'human', 'action': 'apply',
        'patch': rename})
    assert wrong_project.status_code == 400


def test_events_carry_receipts_from_any_editor(client):
    ident = project(client)['id']
    host = client.app.state.host
    queue = host.video.subscribe(ident)
    receipt = setup_timeline(client, ident)
    assert queue.get_nowait() == receipt
    host.video.unsubscribe(ident, queue)


def test_restart_restores_project_receipts_and_undo(tmp_path, monkeypatch):
    monkeypatch.setenv('AXC_SECRET_KEY', 'suqzeVCj3y0XqPUlSGllxZTTFFdHAQX49Qh3-MuKHMs=')
    with TestClient(create_app(HostService(tmp_path, FixtureModel(), seed=False))) as c:
        ident = project(c)['id']
        receipt = setup_timeline(c, ident)
        before = state(c, ident)
    with TestClient(create_app(HostService(tmp_path, FixtureModel(), seed=False))) as c:
        assert state(c, ident) == before and before['undo_command_id'] == 'setup'
        assert c.get(f'/api/video/projects/{ident}/history').json() == [receipt]
        assert edit(c, ident, 'undo', 2, action='undo', target_command_id='setup').status_code == 200
