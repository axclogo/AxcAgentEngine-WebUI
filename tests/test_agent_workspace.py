"""Agent working directories on the real engine. / 真实引擎上的 Agent 工作目录。"""
import json

import pytest
from axc_agent_engine.host import HostServices, WorkspaceCommandExecutor, create_host
from axc_agent_engine.host import LLMStreamChunk

from server.crypto import SecretBox
from server.db import Database
from server.models import FixtureModel
from server.schemas import AgentInput
from server.services.agents import AgentService, build_registry
from server.services.graphs import GraphServiceHost
from server.services.knowledge import KnowledgeService
from server.services.mcp import McpService
from server.services.providers import ProviderService
from server.services.runs import RunLog
from server.services.skills import SkillService


@pytest.fixture
def service(tmp_path):
    db = Database(str(tmp_path / 'host.db'))
    secrets = SecretBox(tmp_path)
    providers = ProviderService(db, secrets)
    svc = AgentService(db, tmp_path, build_registry(), providers, SkillService(db, tmp_path),
                       KnowledgeService(db, tmp_path, providers), GraphServiceHost(db), McpService(db, secrets), RunLog(db))
    yield svc
    db.close()


class ShellCaller(FixtureModel):
    async def stream(self, messages, tools=None, **options):
        if messages[-1]['role'] == 'tool':
            yield LLMStreamChunk(content_delta=messages[-1]['content'])
            return
        yield LLMStreamChunk(tool_call_delta={'index': 0, 'id': 'workspace-call', 'type': 'function',
                             'function': {'name': 'shell', 'arguments': json.dumps({'command': 'pwd'})}},
                             finish_reason='tool_calls')


def create(service, name):
    return service.save(AgentInput.model_validate({'name': name, 'runtime': {}, 'models': {}, 'bindings': {},
                        'plugins': {'builtin_tools': {'enabled': True, 'config': {'load': ['shell']}}},
                        'capabilityGrants': {'builtin_tools': ['shell']}}))


@pytest.mark.asyncio
async def test_shell_uses_distinct_persistent_agent_workspaces(service):
    engine = create_host(plugin_registry=service.registry, services=HostServices(
        command_executor=WorkspaceCommandExecutor(str(service.data / 'workspaces'))))
    a, b = create(service, 'A'), create(service, 'B')
    try:
        for row in (a, b):
            path = service.data / 'workspaces' / row['id']
            instance = await service.instance(engine, row['id'], ShellCaller(), False)
            events = [event async for event in instance.stream_run('执行 pwd', session_id=row['id'])]
            result = '\n'.join(event.content or '' for event in events)
            assert str(path) in result
            assert 'requires a configured workspace' not in result
            assert path.is_dir()
        marker = service.data / 'workspaces' / a['id'] / 'retained.txt'
        marker.write_text('保留')
        await service.unload(engine, a['id'])
        await service.instance(engine, a['id'], ShellCaller(), False)
        assert marker.read_text() == '保留'
        await service.unload(engine, a['id'])
        service.delete(a['id'])
        assert not marker.parent.exists()
        assert (service.data / 'workspaces' / b['id']).is_dir()
    finally:
        await engine.close()


def test_export_uses_agent_id_and_does_not_create_workspaces(service):
    row = create(service, '显示名称')
    path = service.data / 'workspaces' / row['id']
    config = service.render(row, row['name'], service.data / 'skills')
    assert config['runtime']['workspace'] == str(path)
    assert not path.exists()
    service.delete(row['id'])
    assert service.items.find(row['id']) is None


def test_unknown_plugin_with_empty_grants_is_rejected(service):
    body = AgentInput.model_validate({'name': '空授权', 'runtime': {}, 'models': {}, 'plugins': {},
                                      'bindings': {}, 'capabilityGrants': {'unknown_plugin': []}})
    with pytest.raises(ValueError, match='^未知插件：unknown_plugin$'):
        service.save(body)
    assert service.list() == []
