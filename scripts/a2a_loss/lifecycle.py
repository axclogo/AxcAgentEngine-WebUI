"""Revision and attachment traces outside semantic scoring. / 需求变更与附件追踪独立于语义计分。"""

import asyncio
import base64
import json
import tempfile
from pathlib import Path

from pydantic import ValidationError
from axc_agent_engine.tasks import RequirementRevision, TaskContract
from axc_agent_engine.tasks.contracts import TaskLease
from axc_agent_engine.tasks.artifacts import artifact_reference
from axc_agent_engine.tasks.binding import current_binding
from server.routers.tasks import RootBody
from server.services.resources import HostService
from .run import agents, payload, collect, execute
from .sample import FIXTURE, source
from .scripted import ScriptedModel, context
from .archive import evidence_directory
from .trace import Trace


class PausedCoder(ScriptedModel):
    def __init__(self, trace):
        super().__init__(trace)
        self.entered, self.release = asyncio.Event(), asyncio.Event()

    async def stream(self, messages, tools=None, **options):
        async for chunk in super().stream(messages, tools, **options):
            if current_binding().contract.agent_name == "coder":
                self.entered.set()
                await self.release.wait()
            yield chunk


async def running_revision(folder):
    trace, model = Trace(), None
    model = PausedCoder(trace)
    host = HostService(folder, model, seed=False)
    agents(host, False)
    info = {"scenario": "running_revision", "mode": "protocol_supplement"}
    try:
        initial = await host.project_tasks.create(payload("running-revision"))
        ident = initial["contract"]["task_id"]
        task = asyncio.create_task(execute(host, ident))
        await asyncio.wait_for(model.entered.wait(), 10)
        info["before"] = await host.project_tasks.list()
        ref = initial["contract"]["requirements"][0]
        await host.engine.tasks.requirements.revise(
            RequirementRevision(
                scope_id="local-project", requirement_id=ref["requirement_id"], revision=2, source_text=source(2)
            ),
            1,
        )
        info["immediately_after_revision"] = await host.project_tasks.list()
        model.release.set()
        info["error"] = await task
        info = await collect(host, trace, info)
    finally:
        model.release.set()
        await host.close()
    reopened = HostService(folder, ScriptedModel(Trace()), seed=False)
    try:
        info["after_restart"] = await reopened.project_tasks.list()
        info["reexecuted_model_calls"] = len(reopened.model.trace.calls)
    finally:
        await reopened.close()
    return info


async def attachment(folder):
    trace = Trace()
    host = HostService(folder, ScriptedModel(trace), seed=False)
    agents(host, False)
    try:
        first = await host.project_tasks.create(payload("attachment"))
        raw = (FIXTURE / "island-note.txt").read_bytes()
        lease = TaskLease(
            scope_id="local-project", task_id="input-fixture", attempt_id="input-attempt", worker_id="host", fence=1
        )
        ref = artifact_reference(lease, raw, "text/plain")
        await host.project_tasks.resources.artifacts.put(ref, raw)
        error = None
        try:
            RootBody.model_validate({**payload("api").model_dump(mode="json"), "inputs": [ref.model_dump(mode="json")]})
        except ValidationError as exc:
            error = [{"loc": list(e["loc"]), "type": e["type"]} for e in exc.errors()]
        contract = TaskContract.model_validate_json(json.dumps(first["contract"]))
        contract = contract.model_copy(update={"task_id": "attached-host", "agent_name": "auditor", "inputs": (ref,)})
        await host.engine.tasks.submit(contract, "attached-host")
        await execute(host, contract.task_id)
        actual = context(trace.calls[0]["body"]["messages"])["inputs"][0]
        return {
            "source": raw.decode(),
            "expected_reference": ref.model_dump(mode="json"),
            "actual": actual,
            "bytes_equal": base64.b64decode(actual["base64"]) == raw,
            "reference_equal": actual["reference"] == ref.model_dump(mode="json"),
            "public_api_error": error,
            "calls": trace.calls,
            "scope": "trusted host probe; public API rejects input attachments",
        }
    finally:
        await host.close()


async def main():
    folder = evidence_directory()
    folder.mkdir(parents=True, exist_ok=True)
    for name, fn in [("running-revision", running_revision), ("attachment", attachment)]:
        with tempfile.TemporaryDirectory(prefix="axc-loss-lifecycle-") as directory:
            data = await fn(Path(directory))
        (folder / f"supplement-{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
        print(name, "recorded")


if __name__ == "__main__":
    asyncio.run(main())
