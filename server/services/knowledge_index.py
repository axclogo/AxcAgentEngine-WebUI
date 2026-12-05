"""Host-owned index generations and model clients. / 宿主持有的索引版本和模型客户端。"""
from __future__ import annotations
import asyncio
import hashlib
import json
import os
from pathlib import Path
import shutil
from axc_agent_engine.plugins.general.context.knowledge.host import (
    ExternalEmbeddingKnowledgeIndex, KnowledgeDocument, KnowledgeSearchRequest,
    LocalFileIngestionPipeline, WenSuoKnowledgeIndex,
)
from ..models import EmbeddingClient
from .common import safe_filename


class KnowledgeResource:
    """One immutable document generation; close only after borrowers stop. / 不可变文档版本，使用者停止后关闭。"""
    def __init__(self, folder, index, close, temporary=False):
        self.folder, self.index, self._close = folder, index, close
        self.temporary = temporary
        self.client = None
        self.closed = False
        self.lock = asyncio.Lock()

    async def close(self):
        async with self.lock:
            if self.closed:
                return
            await self._close()
            if self.temporary:
                if self.folder.exists():
                    shutil.rmtree(self.folder)
                if self.folder.parent.exists():
                    self.folder.parent.rmdir()
            self.closed = True


def settings(rows, providers):
    modes = {(r['mode'], r['embeddingModel']) for r in rows}
    if len(modes) != 1:
        raise ValueError('同一 Agent 绑定的知识库必须使用相同模式和向量模型')
    mode, ref = next(iter(modes))
    resolved = providers.resolve(ref) if ref else None
    if mode == 'External-Embedding' and (not resolved or resolved[1]['type'] != 'embedding'):
        raise ValueError('知识库所选向量模型不存在、已停用或类型不正确')
    return mode, resolved


def snapshot(root, owner, rows, files, resolved):
    """Copy authorized files before any awaits; never mutate an active generation. / 等待前复制授权文件，不修改在用版本。"""
    payload = [(d['knowledgeId'], d['id'], d['title'], hashlib.sha256(p.read_bytes()).hexdigest()) for d, p in files]
    identity = [rows, payload, resolved[0]['updatedAt'] if resolved else None,
                os.environ.get('AXC_WENSUO_MODELS_DIR', str(Path.home() / '.cache/wensuo/models'))]
    key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    folder = root / owner / key
    source = folder / 'documents'
    source.mkdir(parents=True, exist_ok=True)
    for doc, path in files:
        dest = source / doc['knowledgeId'] / f"{doc['id']}-{safe_filename(doc['title'])}"
        if dest.suffix.lower() != doc['ext']:
            dest = dest.with_name(dest.name + doc['ext'])
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.exists():
            staging = dest.with_name(dest.name + ".tmp")
            shutil.copyfile(path, staging)
            staging.replace(dest)
    return folder


def wensuo_resource(folder, temporary):
    # Construct KnowledgeBase inside the adapter's worker, including dependency/model checks.
    # 在适配器工作线程创建 KnowledgeBase，依赖及模型错误直接抛出。
    def factory():
        from axc_wensuo import KnowledgeBase
        from axc_wensuo.config import Config, DenseConfig
        models = Path(os.environ.get('AXC_WENSUO_MODELS_DIR', Path.home() / '.cache/wensuo/models')).expanduser()
        config = Config(root=folder / 'documents', name='knowledge', index_dir=folder / 'index',
                        models_dir=models, threads=2, dense=DenseConfig(enabled=True))
        return KnowledgeBase(config.root, config=config)
    index = WenSuoKnowledgeIndex(factory)
    return KnowledgeResource(folder, index, index.aclose, temporary)


def external_resource(folder, resolved, temporary):
    provider, model, key = resolved
    client = EmbeddingClient(provider['baseUrl'], key, model['id'])
    index = ExternalEmbeddingKnowledgeIndex(client)
    resource = KnowledgeResource(folder, index, client.close, temporary)
    resource.client = client
    return resource


async def populate(resource):
    if resource.index.mode == 'External-Embedding':
        source = resource.folder / 'documents'
        result = LocalFileIngestionPipeline(workspace=str(source)).ingest(['.'])
        if result.errors:
            raise ValueError('; '.join(result.errors))
        documents = [KnowledgeDocument(id=d.id, text=d.text, source=str(Path(d.source).relative_to(source)),
                                       metadata=d.metadata) for d in result.documents]
        await resource.index.add_documents(documents)
        if not documents:
            await resource.client.embed(['知识库连接校验'])
    # A real query verifies the selected model as well as ingestion; there is no fixture-mode embedding.
    # 真实查询同时校验所选模型与导入，夹具模式也不替换向量模型。
    await resource.index.search_with_trace(KnowledgeSearchRequest('知识库索引校验'))
