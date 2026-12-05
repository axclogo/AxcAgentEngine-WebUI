"""Durable artifact contract and storage failures. / 持久产物契约与存储失败。"""
import sqlite3
import time

from axc_agent_engine.extensions.artifacts import ArtifactLifetime, ArtifactStore
from axc_agent_engine.extensions.errors import InvalidArgumentError, NotFoundError
import pytest

from server.artifacts import PersistentArtifactStore
from server.db import Database


@pytest.mark.asyncio
async def test_artifacts_restart_paging_search_and_borrowed_file(tmp_path):
    db = Database(str(tmp_path / 'host.db'))
    store = PersistentArtifactStore(db)
    assert isinstance(store, ArtifactStore)
    text = await store.write_text('你好\r\nReceipt\nnext', {'nested': {'ok': True}})
    binary = await store.write_bytes(b'bytes\xff')
    source = tmp_path / 'source.txt'
    source.write_text('file evidence')
    file = await store.register_file(str(source))
    text.metadata['nested']['ok'] = False
    db.close()
    db = Database(str(tmp_path / 'host.db'))
    store = PersistentArtifactStore(db)
    try:
        assert (await store.get_artifact(text.id)).metadata['nested']['ok'] is True
        page = await store.read_artifact(text.id, 0, 8)
        assert page.content == '你好\r\n' and page.next_offset == 8 and not page.eof
        match, = await store.search_artifact(text.id, 'receipt')
        assert (match.line, match.offset, match.text) == (2, 8, 'Receipt')
        assert (await store.read_artifact_page(text.id, 2, 8)).content == 'Receipt\n'
        assert (await store.read_artifact(binary.id)).content == 'bytes�'
        assert (await store.read_artifact(file.id)).content == 'file evidence'
        await store.delete_artifact(file.id)
        assert source.read_text() == 'file evidence'
        assert await store.find_artifact(file.id) is None
        with pytest.raises(NotFoundError):
            await store.get_artifact(file.id)
    finally:
        db.close()


@pytest.mark.asyncio
async def test_artifacts_lifetime_and_failed_write(tmp_path):
    db = Database(str(tmp_path / 'host.db'))
    store = PersistentArtifactStore(db)
    try:
        keep = await store.write_text('keep', lifetime=ArtifactLifetime('run', True, 0))
        temporary = await store.write_text('temporary', lifetime=ArtifactLifetime('run'))
        expired = await store.write_text('expired', lifetime=ArtifactLifetime(expires_at=time.time() - 1))
        assert await store.find_artifact(expired.id) is None
        collected = await store.collect_garbage()
        assert collected.deleted == 1 and collected.stats.entries == 2
        await store.delete_run_artifacts('run')
        assert await store.find_artifact(temporary.id) is None
        assert (await store.read_artifact(keep.id)).content == 'keep'
        db.db.execute('PRAGMA query_only=ON')
        with pytest.raises(sqlite3.OperationalError, match='readonly'):
            await store.write_text('must not publish')
        assert store.get_stats().entries == 1
        assert (await store.read_artifact(keep.id)).content == 'keep'
    finally:
        db.close()


@pytest.mark.asyncio
async def test_artifacts_invalid_inputs_and_missing_source(tmp_path):
    db = Database(str(tmp_path / 'host.db'))
    store = PersistentArtifactStore(db)
    try:
        ref = await store.write_text('valid')
        for args in [(ref.id, -1, 1), (ref.id, 0, 0), (ref.id, False, 1), ('', 0, 1)]:
            with pytest.raises(InvalidArgumentError):
                await store.read_artifact(*args)
        with pytest.raises(InvalidArgumentError):
            await store.write_bytes('not bytes')
        with pytest.raises(InvalidArgumentError):
            await store.collect_garbage(float('nan'))
        with pytest.raises(NotFoundError):
            await store.register_file(str(tmp_path / 'missing'))
    finally:
        db.close()
