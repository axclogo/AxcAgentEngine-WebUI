"""Host-owned tool artifacts in SQLite; source files remain borrowed. / 宿主 SQLite 工具产物，源文件仍为借用。"""
import io
import json
import math
from pathlib import Path
import time
from uuid import uuid4

from axc_agent_engine.host import (
    ArtifactCollectionResult, ArtifactLifetime, ArtifactRead, ArtifactSearchMatch, ArtifactStats,
    InvalidArgumentError, NotFoundError, ToolArtifactRef,
)


class PersistentArtifactStore:
    def __init__(self, database):
        # Borrow the host connection; HostService closes it after consumers. / 借用宿主连接，消费者结束后由宿主关闭。
        self.db = database.db
        self.db.execute('''CREATE TABLE IF NOT EXISTS tool_artifacts (
            id TEXT PRIMARY KEY, ref TEXT NOT NULL, payload BLOB, path TEXT,
            run_id TEXT NOT NULL, durable INTEGER NOT NULL, expires_at REAL)''')

    async def write_text(self, content, metadata=None, *, kind='text', lifetime=None):
        if not isinstance(content, str):
            raise InvalidArgumentError('content must be text')
        return await self.write_bytes(content.encode('utf-8'), metadata, kind=kind, lifetime=lifetime)

    async def write_bytes(self, content, metadata=None, *, kind='binary', lifetime=None):
        if not isinstance(content, bytes):
            raise InvalidArgumentError('content must be bytes')
        ref = ToolArtifactRef(uuid4().hex, kind, len(content), metadata or {})
        return self._save(ref, (content, None), lifetime)

    async def register_file(self, path, metadata=None, *, kind='file', lifetime=None):
        source = Path(path).expanduser().resolve()
        try:
            size = source.stat().st_size
        except FileNotFoundError as error:
            raise NotFoundError(f'Artifact source file not found: {source}') from error
        ref = ToolArtifactRef(uuid4().hex, kind, size, {**(metadata or {}), 'path': str(source)})
        return self._save(ref, (None, str(source)), lifetime)

    def _save(self, ref, source, lifetime):
        # No implicit cache expiry: historical tool receipts must remain readable. / 不设缓存过期，历史工具回执需可读。
        lifetime = lifetime if lifetime is not None else ArtifactLifetime(durable=True)
        expires_at = None if lifetime.durable else lifetime.expires_at
        if expires_at is not None:
            self._timestamp(expires_at)
            ref.metadata['expires_at'] = expires_at
        if lifetime.run_id:
            ref.metadata['run_id'] = lifetime.run_id
        if lifetime.durable:
            ref.metadata['durable'] = True
        with self.db:
            self.db.execute('INSERT INTO tool_artifacts VALUES (?,?,?,?,?,?,?)', (
                ref.id, json.dumps(ref.to_dict(), ensure_ascii=False, allow_nan=False), *source,
                lifetime.run_id, lifetime.durable, expires_at))
        return ref

    def _entry(self, artifact_id):
        self._identifier(artifact_id, 'artifact_id')
        row = self.db.execute('SELECT ref, payload, path, expires_at FROM tool_artifacts WHERE id=?',
                              (artifact_id,)).fetchone()
        if row is None or (row[3] is not None and row[3] <= time.time()):
            return None
        return row

    def _require(self, artifact_id):
        row = self._entry(artifact_id)
        if row is None:
            raise NotFoundError(f'Artifact not found: {artifact_id}')
        return row

    async def find_artifact(self, artifact_id):
        row = self._entry(artifact_id)
        return ToolArtifactRef.from_dict(json.loads(row[0])) if row else None

    async def get_artifact(self, artifact_id):
        return ToolArtifactRef.from_dict(json.loads(self._require(artifact_id)[0]))

    def _open(self, row):
        if row[2] is None:
            return io.BytesIO(row[1])
        try:
            return open(row[2], 'rb')
        except FileNotFoundError as error:
            raise NotFoundError(f'Artifact source file not found: {row[2]}') from error

    async def read_artifact(self, artifact_id, offset=0, limit=4000):
        self._integer(offset, 'offset', 0)
        self._integer(limit, 'limit', 1)
        row = self._require(artifact_id)
        with self._open(row) as source:
            source.seek(0, 2)
            size = source.tell()
            source.seek(offset)
            payload = source.read(limit)
        end = offset + len(payload)
        eof = end >= size
        return ArtifactRead(payload.decode('utf-8', errors='replace'), artifact_id,
                            offset, limit, None if eof else end, size, eof)

    async def read_artifact_page(self, artifact_id, page=1, page_size=4000):
        self._integer(page, 'page', 1)
        self._integer(page_size, 'page_size', 1)
        return await self.read_artifact(artifact_id, (page - 1) * page_size, page_size)

    async def search_artifact(self, artifact_id, query, max_results=20):
        self._identifier(query, 'query')
        self._integer(max_results, 'max_results', 1)
        results, offset = [], 0
        with self._open(self._require(artifact_id)) as source:
            for number, raw in enumerate(source, 1):
                text = raw.decode('utf-8', errors='replace').rstrip('\r\n')
                if query.casefold() in text.casefold():
                    results.append(ArtifactSearchMatch(number, text, offset))
                    if len(results) >= max_results:
                        break
                offset += len(raw)
        return results

    async def delete_artifact(self, artifact_id):
        self._require(artifact_id)
        with self.db:
            self.db.execute('DELETE FROM tool_artifacts WHERE id=?', (artifact_id,))

    async def delete_run_artifacts(self, run_id):
        self._identifier(run_id, 'run_id')
        with self.db:
            self.db.execute('DELETE FROM tool_artifacts WHERE run_id=? AND durable=0', (run_id,))

    async def collect_garbage(self, now=None):
        if now is not None:
            self._timestamp(now)
        with self.db:
            deleted = self.db.execute('DELETE FROM tool_artifacts WHERE expires_at<=?',
                                      (time.time() if now is None else now,)).rowcount
        return ArtifactCollectionResult(deleted, self.get_stats())

    def get_stats(self):
        count, size = self.db.execute(
            'SELECT count(*), coalesce(sum(length(payload)),0) FROM tool_artifacts').fetchone()
        return ArtifactStats(count, size, None, None, None)

    @staticmethod
    def _identifier(value, name):
        if not isinstance(value, str) or not value.strip():
            raise InvalidArgumentError(f'{name} must be a nonempty string: {value!r}')

    @staticmethod
    def _integer(value, name, minimum):
        if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
            raise InvalidArgumentError(f'{name} must be an integer >= {minimum}')

    @staticmethod
    def _timestamp(value):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise InvalidArgumentError('timestamp must be finite')
