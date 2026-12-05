"""Host entry acceptance with real BGE, HTTP embeddings and persisted data. / 真实向量与持久化的宿主入口验收。"""
import asyncio
import json
import pytest
from fastapi.testclient import TestClient
from axc_agent_engine.host import RunOptions
from axc_agent_engine.plugins.general.context.knowledge.host import KnowledgeSearchRequest
from server.app import create_app
from server.models import FixtureModel
from server.schemas import AgentInput, KnowledgeInput, ProviderInput
from server.services.resources import HostService
from test_studio import agent_body, chat
from test_studio_features import ToolCaller


def bound_agent(host, kb):
    return host.agents_svc.save(AgentInput.model_validate(agent_body(
        '读者', bindings={'knowledge': [kb['id']]})))['id']


def embedding_ref(host, endpoint):
    provider = host.providers.save(ProviderInput.model_validate({
        'name': '真实本地向量服务', 'baseUrl': endpoint,
        'models': [{'id': m, 'type': 'embedding'} for m in ('bge-a', 'bge-b')]}))
    return provider['id'] + ':bge-a'


def index_for(host, agent_id):
    return next(c for c in host.agents_svc.cache[agent_id][2] if hasattr(c, 'index'))


@pytest.mark.asyncio
async def test_bge_host_search_read_shutdown_restart(tmp_path):
    model = ToolCaller('knowledge_search', {'query': '如何备份', 'include_trace': True})
    host = HostService(tmp_path, model)
    await host.recover()
    try:
        kb = await host.knowledge.save(KnowledgeInput(name='运维手册'))
        await host.knowledge.add_text(kb['id'], '备份指南', '# 备份\n每天将配置导出到 ORCHID-77，再核对校验和。')
        ident = bound_agent(host, kb)
        agent = await host.agent(ident)
        assert host.agents_svc.render(host.agents_svc.items.get(ident), ident, tmp_path)['plugins']['knowledge']['mode'] == 'WenSuo-BGE'
        resource = index_for(host, ident)
        result = await resource.index.search_with_trace(KnowledgeSearchRequest('如何备份', include_trace=True))
        assert result.ranked and result.results and not result.metadata['sync_status']['incomplete']
        assert result.metadata['diagnostics']['dense_candidates'] > 0
        hit = result.results[0]
        assert hit.metadata['backend_rank'] == 1 and hit.citation['doc_sha256']
        await agent.run('如何备份', options=RunOptions(stream=True))
        assert 'ORCHID-77' in model.seen[-1] and hit.citation['doc_sha256'] in model.seen[-1]
        model.name = 'knowledge_read'
        model.arguments = {k: hit.citation[k] for k in ('document_id',)}
        model.arguments['expected_sha256'] = hit.citation['doc_sha256']
        await agent.run('阅读引用原文', options=RunOptions(stream=True))
        assert 'ORCHID-77' in model.seen[-1]
        with pytest.raises(Exception, match='(?i)(version|hash|版本|sha256)'):
            await resource.index.read_document(hit.citation['document_id'], expected_sha256='0' * 64)
        folder = resource.folder
    finally:
        await host.close()
    assert resource.closed and folder.is_dir()
    with pytest.raises(RuntimeError, match='closed'):
        await resource.index.search('备份')
    restarted = HostService(tmp_path, FixtureModel())
    await restarted.recover()
    try:
        await restarted.agent(ident)
        reopened = index_for(restarted, ident)
        assert reopened.folder == folder
        page = await reopened.index.read_document(hit.citation['document_id'], expected_sha256=hit.citation['doc_sha256'])
        assert 'ORCHID-77' in page['text']
    finally:
        await restarted.close()


def test_http_external_switch_failure_and_restart(tmp_path, embedding_server):
    calls = embedding_server.calls
    host = HostService(tmp_path, ToolCaller('knowledge_search', {'query': '口令'}))
    with TestClient(create_app(host), raise_server_exceptions=False) as client:
        ref = embedding_ref(host, embedding_server.url)
        body = {'name': '口令库', 'mode': 'External-Embedding', 'embeddingModel': ref}
        kb = client.post('/api/knowledge', json=body).json()
        route = '/api/knowledge/' + kb['id']
        added = client.post(route + '/documents', json={'title': '指南', 'content': '口令是 ORCHID-77'})
        assert added.status_code == 200, added.text
        ident = bound_agent(host, kb)
        _, state = chat(client, ident, '口令')
        assert state['meta']['status'] == 'completed'
        assert any(c['model'] == 'bge-a' and 'ORCHID-77' in str(c['input']) for c in calls)
        assert any(c['model'] == 'bge-a' and c['input'] == ['口令'] for c in calls)
        old = client.get(route).json()
        resource = index_for(host, ident)
        embedding_server.fail = True
        failed = client.put(route, json={**body, 'embeddingModel': ref.replace('bge-a', 'bge-b')})
        assert failed.status_code == 500 and '503' in failed.json()['error']
        assert client.get(route).json() == old and not resource.closed
        failed = client.post(route + '/documents', json={'title': '新文档', 'content': '禁止提交的失败文档'})
        assert failed.status_code == 500
        assert len(client.get(route + '/documents').json()) == 1
        embedding_server.fail = False
        changed = client.put(route, json={**body, 'embeddingModel': ref.replace('bge-a', 'bge-b')})
        assert changed.status_code == 200
        assert any(c['model'] == 'bge-b' and 'ORCHID-77' in str(c['input']) for c in calls)
        chat(client, ident, '口令')
        assert resource.closed and any(c['model'] == 'bge-b' and c['input'] == ['口令'] for c in calls)
        assert client.put(route, json={'name': '口令库', 'mode': 'WenSuo-BGE'}).status_code == 200
        _, state = chat(client, ident, '口令')
        assert 'WenSuo-BGE' in json.dumps(state, ensure_ascii=False)
        assert client.put(route, json=body).status_code == 200
    before = len(calls)
    host = HostService(tmp_path, ToolCaller('knowledge_search', {'query': '口令'}))
    with TestClient(create_app(host)) as client:
        _, state = chat(client, ident, '口令')
        assert 'ORCHID-77' in json.dumps(state)
        assert any('ORCHID-77' in str(c['input']) for c in calls[before:])
    assert all(r.closed for r in host.knowledge.resources)


@pytest.mark.asyncio
async def test_external_concurrent_snapshot_cancel_and_query_error(tmp_path, embedding_server):
    host = HostService(tmp_path, FixtureModel())
    try:
        ref = embedding_ref(host, embedding_server.url)
        kb = await host.knowledge.save(KnowledgeInput(name='并发', mode='External-Embedding', embedding_model=ref))
        await host.knowledge.add_text(kb['id'], '旧版', '原有效文档 OLD-VERSION')
        ident = bound_agent(host, kb)
        await host.agent(ident)
        old = index_for(host, ident)
        embedding_server.pause = '等待查询'
        query = asyncio.create_task(old.index.search('等待查询'))
        assert await asyncio.to_thread(embedding_server.entered.wait, 5)
        await host.knowledge.add_text(kb['id'], '新版', '新文档 NEW-VERSION')
        embedding_server.release.set()
        result = await query
        assert all('NEW-VERSION' not in h.text for h in result)
        await host.agent(ident)
        current = index_for(host, ident)
        assert old.closed and any('NEW-VERSION' in h.text for h in await current.index.search('NEW-VERSION'))
        embedding_server.release.clear()
        embedding_server.entered.clear()
        embedding_server.pause = '取消更新'
        update = asyncio.create_task(host.knowledge.add_text(kb['id'], '取消', '取消更新'))
        assert await asyncio.to_thread(embedding_server.entered.wait, 5)
        update.cancel()
        with pytest.raises(asyncio.CancelledError):
            await update
        embedding_server.release.set()
        assert len(host.knowledge.documents(kb['id'])) == 2 and not current.closed
        embedding_server.fail = True
        with pytest.raises(Exception, match='503'):
            await current.index.search('失败查询')
        embedding_server.fail = False
        assert await current.index.search('NEW-VERSION')
    finally:
        embedding_server.release.set()
        await host.close()


@pytest.mark.asyncio
async def test_missing_bge_assets_and_resource_close_retry(tmp_path, monkeypatch):
    host = HostService(tmp_path, FixtureModel())
    try:
        monkeypatch.setenv('AXC_WENSUO_MODELS_DIR', str(tmp_path / 'missing-models'))
        with pytest.raises(Exception, match='模型未就绪'):
            await host.knowledge.save(KnowledgeInput(name='缺模型'))
        assert host.knowledge.list() == []
        monkeypatch.delenv('AXC_WENSUO_MODELS_DIR')
        kb = await host.knowledge.save(KnowledgeInput(name='可用'))
        ident = bound_agent(host, kb)
        await host.agent(ident)
        resource = index_for(host, ident)
        close = resource._close
        async def failing_close():
            raise OSError('验收关闭失败')
        resource._close = failing_close
        with pytest.raises(ExceptionGroup, match='关闭失败'):
            await host.close()
        assert not resource.closed and resource in host.agents_svc.owned_clients
        resource._close = close
    finally:
        await host.close()
    assert resource.closed


def test_http_invalid_modes_and_removed_config(tmp_path):
    host = HostService(tmp_path, FixtureModel())
    with TestClient(create_app(host)) as client:
        for body in ({'name': 'x', 'mode': 'keyword'}, {'name': 'x', 'mode': 'External-Embedding'},
                     {'name': 'x', 'embeddingModel': 'p:m'}):
            assert client.post('/api/knowledge', json=body).status_code == 422
        old = {'id': 'old', 'name': '旧库', 'embeddingModel': None, 'enabled': True}
        host.knowledge.items.put(old)
        assert client.get('/api/knowledge').status_code == 400
        body = agent_body('旧配置', plugins={'knowledge': {'enabled': True, 'config': {'sources': ['x']}}})
        result = client.post('/api/agents/validate', json=body).json()
        assert not result['ok']


@pytest.mark.asyncio
async def test_bge_worker_creation_cancel_and_join(tmp_path, monkeypatch):
    import threading
    import axc_wensuo
    entered, release = threading.Event(), threading.Event()
    threads, closes = [], []
    original = axc_wensuo.KnowledgeBase
    class ObservedKB(original):
        def __init__(self, *args, **kwargs):
            threads.append(threading.get_ident())
            super().__init__(*args, **kwargs)
        def search(self, query, **options):
            if query == 'BLOCK':
                entered.set()
                assert release.wait(5)
            return super().search(query, **options)
        def close(self):
            super().close()
            closes.append(threading.get_ident())
    monkeypatch.setattr(axc_wensuo, 'KnowledgeBase', ObservedKB)
    host = HostService(tmp_path, FixtureModel())
    try:
        kb = await host.knowledge.save(KnowledgeInput(name='线程'))
        await host.knowledge.add_text(kb['id'], '原文', '线程验收文档')
        ident = bound_agent(host, kb)
        await host.agent(ident)
        resource = index_for(host, ident)
        query = asyncio.create_task(resource.index.search('BLOCK'))
        assert await asyncio.to_thread(entered.wait, 5)
        query.cancel()
        with pytest.raises(asyncio.CancelledError):
            await query
        closing = asyncio.create_task(host.close())
        await asyncio.sleep(0.03)
        assert not closing.done() and not resource.closed
        release.set()
        await asyncio.wait_for(closing, 5)
        assert resource.closed and threads == closes
        assert threading.get_ident() not in threads
    finally:
        release.set()
        await host.close()


@pytest.mark.asyncio
async def test_failed_metadata_commit_preserves_documents(tmp_path, monkeypatch):
    host = HostService(tmp_path, FixtureModel())
    try:
        kb = await host.knowledge.save(KnowledgeInput(name='存储失败'))
        await host.knowledge.add_text(kb['id'], '有效文档', '保留原文')
        before = host.knowledge.files([kb])
        def fail(_changes):
            raise OSError('磁盘写入失败')
        monkeypatch.setattr(host.db, 'write_records', fail)
        with pytest.raises(OSError, match='磁盘写入失败'):
            await host.knowledge.add_text(kb['id'], '失败文档', '不得发布')
        assert host.knowledge.files([kb]) == before
        assert len(list(host.knowledge.dir(kb['id']).iterdir())) == 1
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_delete_unbinds_agent_without_destroying_borrowed_snapshot(tmp_path):
    host = HostService(tmp_path, FixtureModel())
    try:
        kb = await host.knowledge.save(KnowledgeInput(name='删除解绑'))
        await host.knowledge.add_text(kb['id'], '原文', '运行中的旧版本仍可检索')
        ident = bound_agent(host, kb)
        await host.agent(ident)
        old = index_for(host, ident)
        await host.knowledge.delete(kb['id'])
        assert host.agents_svc.items.get(ident)['bindings']['knowledge'] == []
        assert not host.knowledge.dir(kb['id']).exists()
        assert not old.closed and await old.index.search('旧版本')
        await host.agent(ident)
        assert old.closed and host.agents_svc.cache[ident][2] == []
    finally:
        await host.close()


@pytest.mark.asyncio
async def test_temporary_cleanup_retry_after_partial_directory_removal(tmp_path, monkeypatch):
    from pathlib import Path
    from server.services.knowledge_index import KnowledgeResource
    folder = tmp_path / 'validation' / 'generation'
    folder.mkdir(parents=True)
    async def close():
        pass
    resource = KnowledgeResource(folder, None, close, temporary=True)
    rmdir = Path.rmdir
    def fail_parent(path):
        if path == folder.parent:
            raise OSError('父目录暂时无法删除')
        return rmdir(path)
    monkeypatch.setattr(Path, 'rmdir', fail_parent)
    with pytest.raises(OSError, match='父目录'):
        await resource.close()
    assert not folder.exists() and not resource.closed
    monkeypatch.setattr(Path, 'rmdir', rmdir)
    await resource.close()
    assert resource.closed and not folder.parent.exists()
