"""Deterministic browser-only fault injection host. / 仅用于浏览器验收的确定性故障宿主。"""
import asyncio
import os
from pathlib import Path
from axc_agent_engine.tasks.binding import current_binding
from server.app import create_app
from server.services.resources import HostService
from server.services import task_projects
from server.services.task_checks import expected_result
from test_a2a_integration import TaskModel, CollaborationModel, engineering_agents


class BrowserModel(TaskModel):
    def __init__(self):
        super().__init__()
        self.collaboration = CollaborationModel()

    async def stream(self, messages, tools=None, **options):
        binding = current_binding()
        if binding and binding.contract.checks[0].verifier_id == 'python_function':
            async for chunk in self.collaboration.stream(messages, tools, **options):
                yield chunk
            return
        if binding:
            objective = binding.contract.objective
            self.output = 'write_disconnect' if '断连' in objective else 41 if '错误结果' in objective else 42
            self.delay = 60 if '等待取消' in objective else .1
        async for chunk in super().stream(messages, tools, **options):
            yield chunk


async def slow_verify(request):
    await asyncio.sleep(2)
    return await expected_result(request)


task_projects.expected_result = slow_verify
host = HostService(Path(os.environ['AXC_DATA']), BrowserModel(), seed=True)
if not host.agents_svc.items.find('lead'):
    engineering_agents(host)
app = create_app(host)
