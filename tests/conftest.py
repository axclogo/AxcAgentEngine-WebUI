"""Shared fixtures for the session-operation tests. / 会话操作测试共用的夹具。"""
import pytest_asyncio

from server.services.resources import HostService
from test_sessions import Script


@pytest_asyncio.fixture
async def host(tmp_path):
    """Host on the real engine with the scripted model. / 真实引擎 + 脚本模型的宿主。"""
    h = HostService(tmp_path, Script(), db=str(tmp_path / 'host.db'))
    h.test_path = tmp_path
    yield h
    h.model.release()
    await h.close()

