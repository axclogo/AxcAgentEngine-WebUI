"""Public adapter requests, migration and failed-result evidence. / 公开适配调用、迁移与失败证据。"""
import asyncio
import json
import httpx
import pytest
from fastapi.testclient import TestClient
from server.app import create_app
from server.models import openai_client
from server.services.resources import HostService
from server.db import Database
from scripts.migrate_knowledge import migrate
from test_studio import agent_body, chat
from test_studio_features import ToolCaller


@pytest.mark.asyncio
async def test_provider_public_adapter_wire_options(monkeypatch):
    seen = []
    def handler(request):
        payload = json.loads(request.content)
        seen.append(payload)
        if payload.get('stream'):
            return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        return httpx.Response(200, json={'choices': [{'message': {'role': 'assistant', 'content': 'ok'}}]})
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kw: original(transport=httpx.MockTransport(handler), **kw))
    client = openai_client('http://provider.example/v1', 'k', 'm')
    messages = [{'role': 'assistant', 'content': '', 'tool_calls': [{'id': 'c', 'function': {'name': 'x', 'arguments': '{}'}}]}]
    try:
        assert (await client.chat(messages)).message.content == 'ok'
        assert [c.content_delta async for c in client.stream(messages, thinking='always')] == ['ok']
        await client.chat(messages, thinking='never')
        assert 'stream_options' not in seen[0] and 'thinking' not in seen[0]
        assert seen[1]['stream_options'] == {'include_usage': True}
        assert seen[1]['thinking']['type'] == 'enabled' and seen[2]['thinking']['type'] == 'disabled'
        assert all(p['messages'][0]['tool_calls'][0]['type'] == 'function' for p in seen)
        assert 'type' not in messages[0]['tool_calls'][0]
    finally:
        await client.close()
    assert not client.clients


def test_explicit_migration_backups_and_removes_old_config(tmp_path):
    path = tmp_path / 'workbench.db'
    db = Database(str(path))
    db.put('knowledge', 'bge', {'id': 'bge', 'embeddingModel': None})
    db.put('knowledge', 'external', {'id': 'external', 'embeddingModel': 'p:m'})
    db.put('agent', 'a', {'plugins': {'knowledge': {'config': {'sources': ['/old'], 'rerank': True}}, 'memory': {'enabled': True}}})
    db.close()
    backup, count = migrate(path)
    assert count == 3 and backup.is_file()
    db, before = Database(str(path)), Database(str(backup))
    try:
        assert db.get('knowledge', 'bge')['mode'] == 'WenSuo-BGE'
        assert db.get('knowledge', 'external')['mode'] == 'External-Embedding'
        assert db.get('agent', 'a')['plugins'] == {'memory': {'enabled': True}}
        assert 'mode' not in before.get('knowledge', 'bge')
        assert migrate(path)[1] == 0
    finally:
        db.close()
        before.close()


def test_failed_shell_retains_real_output_artifact_and_restart(tmp_path):
    # Oversized output and a real nonzero exit, not a fabricated successful receipt. / 真实大输出与非零退出。
    command = "printf 'receipt-proof\\n'; head -c 70000 /dev/zero | tr '\\0' x; exit 7"
    model = ToolCaller('shell', {'command': command})
    host = HostService(tmp_path, model)
    with TestClient(create_app(host)) as client:
        agent = client.post('/api/agents', json=agent_body('失败命令',
            plugins={'builtin_tools': {'enabled': True, 'config': {'load': ['shell']}}},
            capabilityGrants={'builtin_tools': ['shell']})).json()
        conv, state = chat(client, agent['id'], '执行验收命令')
        tool = next(p for m in state['messages'] for p in m.get('parts', []) if p['kind'] == 'tool')
        assert tool['status'] == 'failed' and '7' in tool['text']
        assert tool['metadata']['artifacts'], tool
        evidence = tool['metadata']
    host = HostService(tmp_path, model)
    with TestClient(create_app(host)) as client:
        state = client.get(f'/api/conversation/{conv}', params={'scope': '{"key":"local"}'}).json()
        tool = next(p for m in state['messages'] for p in m.get('parts', []) if p['kind'] == 'tool')
        assert tool['metadata'] == evidence
        ref = evidence['artifacts'][0]
        page = client.portal.call(host.artifacts.read_artifact, ref['id'], 0, 80000)
        assert 'receipt-proof' in page.content and len(page.content) > 70000
        matches = client.portal.call(host.artifacts.search_artifact, ref['id'], 'receipt-proof')
        assert matches and matches[0].line == 1
        host.model = ToolCaller('artifact_read', {'artifact_id': ref['id'], 'offset': 0, 'limit': 100})
        reader = client.post('/api/agents', json=agent_body('读取历史产物',
            plugins={'builtin_tools': {'enabled': True, 'config': {'load': ['artifact_read']}}})).json()
        _, read = chat(client, reader['id'], '读取上次运行的产物')
        result = next(p for m in read['messages'] for p in m.get('parts', []) if p['kind'] == 'tool')
        assert result['status'] == 'completed' and 'receipt-proof' in result['text']


def test_graph_store_persistence_failure_rolls_back_and_preserves_ids():
    from copy import deepcopy
    from axc_agent_engine.plugins.general.context.graph.host import GraphStore
    from server.graph_store import PersistentGraphStore
    saved = []
    def persist(value):
        saved.append(deepcopy(value))
    store = PersistentGraphStore(persist)
    assert isinstance(store, GraphStore)
    first = store.upsert_entity(' 星辰 ', 'system', ['Starlight'])
    assert store.find_entity('STARLIGHT', 'system')['id'] == first['id']
    relation = store.upsert_relation('星辰', '终端')
    before = store.dump()
    def failed(value):
        raise OSError('持久化失败')
    store._persist = failed
    with pytest.raises(OSError):
        store.delete_entity(first['id'])
    assert store.dump() == before
    restored = PersistentGraphStore(persist, before)
    assert restored.get_entity(first['id']) == store.get_entity(first['id'])
    assert restored.get_relation(relation['id']) == store.get_relation(relation['id'])
    assert restored.search('starlight')[0].entity['id'] == first['id']
    assert restored.search('starlight')[0].relations[0]['id'] == relation['id']


@pytest.mark.asyncio
async def test_mcp_test_close_failure_retains_connection(tmp_path, monkeypatch):
    from server.schemas import McpInput
    from server.models import FixtureModel
    host = HostService(tmp_path, FixtureModel())
    class Connection:
        fail = True
        def __init__(self, config):
            pass
        async def connect(self):
            pass
        async def list_tools(self):
            return []
        async def close(self):
            if self.fail:
                raise OSError('MCP 关闭失败')
    monkeypatch.setattr('server.services.mcp.MCPConnection', Connection)
    row = host.mcp.save(McpInput(name='probe', transport='http', url='http://localhost/mcp'))
    try:
        with pytest.raises(OSError, match='关闭失败'):
            await host.mcp.test(row['id'])
        assert len(host.mcp.connections) == 1
        Connection.fail = False
    finally:
        await host.close()
    assert not host.mcp.connections
