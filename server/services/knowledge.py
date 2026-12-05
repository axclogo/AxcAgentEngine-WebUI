"""Knowledge bases: documents at ``{data}/knowledge/{id}/{docId}{ext}``. / 知识库文档存储。"""
from __future__ import annotations
from pathlib import Path
import asyncio
import shutil
from ..schemas import KnowledgeInput
from .knowledge_index import settings, snapshot, wensuo_resource, external_resource, populate
from .common import Collection, NotFound, now, safe_filename, suffix, uid

MAX_DOCUMENT = 20 * 1024 * 1024
# Extensions the engine knowledge plugin can parse. / 引擎知识库插件可解析的扩展名。
EXTENSIONS = {
    '.txt': 'text/plain', '.md': 'text/markdown', '.markdown': 'text/markdown', '.rst': 'text/x-rst',
    '.json': 'application/json', '.yaml': 'application/yaml', '.yml': 'application/yaml', '.toml': 'application/toml',
    '.py': 'text/x-python', '.js': 'text/javascript', '.ts': 'text/typescript', '.pdf': 'application/pdf',
}


class KnowledgeService:
    def __init__(self, db, data: Path, providers):
        self.providers = providers
        self.items = Collection(db, 'knowledge', '知识库')
        self.docs = Collection(db, 'knowledge_doc', '文档')
        self.root = data / 'knowledge'
        self.index_root = data / 'knowledge-indexes'
        self.resources = []
        self.lock = asyncio.Lock()
        self.closing = False

    def dir(self, ident: str) -> Path:
        return self.root / ident

    def documents(self, ident: str) -> list[dict]:
        self.items.get(ident)
        return [d for d in self.docs.all() if d['knowledgeId'] == ident]

    def public(self, row: dict) -> dict:
        self.bound([row['id']])
        docs = [d for d in self.docs.all() if d['knowledgeId'] == row['id']]
        return {**row, 'documentCount': len(docs), 'totalBytes': sum(d['size'] for d in docs)}

    def public_doc(self, doc: dict) -> dict:
        return {k: doc[k] for k in ('id', 'title', 'size', 'contentType', 'createdAt')}

    def list(self) -> list[dict]:
        return [self.public(r) for r in self.items.all()]

    async def save(self, body: KnowledgeInput, ident: str | None = None) -> dict:
        async with self.lock:
            old = self.items.get(ident) if ident else None
            stamp = now()
            row = {**body.dump(), 'id': ident or uid(), 'createdAt': old['createdAt'] if old else stamp,
                   'updatedAt': stamp}
            files = self.files([old]) if old else []
            resource = await self.build([row], files, 'validation-' + uid(), temporary=True)
            await resource.close()
            self.dir(row['id']).mkdir(parents=True, exist_ok=True)
            return self.public(self.items.put(row))

    async def delete(self, ident: str) -> None:
        async with self.lock:
            self._delete(ident)

    def _delete(self, ident: str) -> None:
        self.items.get(ident)
        changes = [('knowledge', ident, None)]
        changes += [('knowledge_doc', d['id'], None) for d in self.documents(ident)]
        for agent_id, row in self.items.db.items('agent'):
            if ident in row['bindings']['knowledge']:
                bindings = {**row['bindings'], 'knowledge': [k for k in row['bindings']['knowledge'] if k != ident]}
                changes.append(('agent', agent_id, {**row, 'bindings': bindings, 'updatedAt': now()}))
        self.items.db.write_records(changes)
        try:
            shutil.rmtree(self.dir(ident))
        except OSError as exc:
            raise OSError(f'知识库删除及解绑已提交，但原文清理失败：{exc}') from exc

    async def add(self, ident: str, filename: str, content: bytes) -> dict:
        async with self.lock:
            return await self._add(ident, filename, content)

    async def _add(self, ident: str, filename: str, content: bytes, title: str | None = None) -> dict:
        kb = self.items.get(ident)
        if len(content) > MAX_DOCUMENT:
            raise ValueError('单个文档不能超过 20 MB')
        ext = suffix(filename)
        if ext not in EXTENSIONS:
            raise ValueError(f'不支持的文档类型：{ext or "无扩展名"}，支持 {" ".join(sorted(EXTENSIONS))}')
        doc_id = uid()
        folder = self.dir(ident)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f'{doc_id}{ext}').write_bytes(content)
        doc = {'id': doc_id, 'knowledgeId': ident, 'title': title or safe_filename(filename), 'size': len(content),
               'contentType': EXTENSIONS[ext], 'ext': ext, 'createdAt': now()}
        path = folder / f'{doc_id}{ext}'
        try:
            resource = await self.build([kb], [*self.files([kb]), (doc, path)], 'validation-' + uid(), temporary=True)
            await resource.close()
            self.items.db.write_records([('knowledge_doc', doc_id, doc),
                                         ('knowledge', ident, {**kb, 'updatedAt': now()})])
        except BaseException:
            path.unlink()
            raise
        return self.public_doc(doc)

    async def add_text(self, ident: str, title: str, content: str) -> dict:
        name = safe_filename(title, 'document')
        if suffix(name) not in ('.md', '.txt'):
            name += '.md'
        async with self.lock:
            return await self._add(ident, name, content.encode('utf-8'), title.strip())

    def document(self, ident: str, doc_id: str) -> tuple[dict, Path]:
        doc = self.docs.get(doc_id)
        if doc['knowledgeId'] != ident:
            raise NotFound('文档不存在')
        return doc, self.dir(ident) / f"{doc_id}{doc['ext']}"

    async def remove_document(self, ident: str, doc_id: str) -> None:
        async with self.lock:
            _, path = self.document(ident, doc_id)
            kb = self.items.get(ident)
            files = [(d, p) for d, p in self.files([kb]) if d['id'] != doc_id]
            resource = await self.build([kb], files, 'validation-' + uid(), temporary=True)
            await resource.close()
            self.items.db.write_records([('knowledge_doc', doc_id, None),
                                         ('knowledge', ident, {**kb, 'updatedAt': now()})])
            try:
                path.unlink()
            except OSError as exc:
                raise OSError(f'文档删除已提交，但原文件清理失败：{exc}') from exc

    def bound(self, ids):
        rows = [self.items.get(i) for i in ids]
        for row in rows:
            if 'mode' not in row:
                raise ValueError('旧知识库需要显式迁移：请运行 scripts/migrate_knowledge.py')
            KnowledgeInput.model_validate(row)
        return [r for r in rows if r['enabled']]

    def binding_mode(self, ids):
        rows = self.bound(ids)
        return settings(rows, self.providers)[0] if rows else None

    def files(self, rows):
        return [(d, self.document(row['id'], d['id'])[1]) for row in rows for d in self.documents(row['id'])]

    async def build(self, rows, files, owner, temporary=False):
        if self.closing:
            raise RuntimeError('知识库资源正在关闭')
        mode, resolved = settings(rows, self.providers)
        folder = snapshot(self.index_root, owner, rows, files, resolved)
        resource = (wensuo_resource(folder, temporary) if mode == 'WenSuo-BGE'
                    else external_resource(folder, resolved, temporary))
        self.resources = [r for r in self.resources if not r.closed]
        self.resources.append(resource)
        try:
            await populate(resource)
        except BaseException as error:
            try:
                await resource.close()
            except BaseException as cleanup:
                raise BaseExceptionGroup('知识索引初始化及清理失败', [error, cleanup]) from None
            raise
        return resource

    async def acquire(self, ids, owner, temporary=False):
        async with self.lock:
            rows = self.bound(ids)
            return await self.build(rows, self.files(rows), owner, temporary) if rows else None

    async def close(self):
        self.closing = True
        async with self.lock:
            errors = []
            for resource in self.resources:
                try:
                    await resource.close()
                except BaseException as exc:
                    errors.append(exc)
            self.resources = [r for r in self.resources if not r.closed]
            if errors:
                raise BaseExceptionGroup('知识库资源关闭失败，可重试', errors)
