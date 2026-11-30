"""Execute isolated host traces and preserve every outcome. / 执行隔离宿主追踪，保留全部实际结果。"""

import argparse
import asyncio
import hashlib
import json
import tempfile
from pathlib import Path

from axc_agent_engine import LLMConfig
from axc_agent_engine.tasks.errors import TaskError
from axc_agent_engine.tasks import RequirementRevision
from server.routers.tasks import RootBody
from server.schemas import AgentInput
from server.services.resources import HostService
from scripts.a2a_real_smoke import provider_from
from .sample import ROLES, OUTPUT_GUIDE, SCHEMA, source, rule
from .archive import evidence_directory
from .trace import Trace, RecordedClient
from .scripted import ScriptedModel

COMPRESS = {
    "recent_window": {"rounds": 1},
    "context_window": {"max_input_tokens": 6500, "reserve_output_tokens": 2000},
    "summary": {"enabled": True, "after_rounds": 1},
    "tool_summary": {"enabled": True, "max_chars": 600},
}


class PartialClient(RecordedClient):
    async def stream(self, messages, tools=None, **options):
        from axc_agent_engine.tasks.binding import current_binding

        binding = current_binding()
        if binding and binding.contract.agent_name == "auditor":
            self.trace.interventions.append(
                {
                    "task_id": binding.contract.task_id,
                    "stage": "before_provider_send",
                    "reason": "synthetic audit service unavailable",
                    "prepared_messages": messages,
                }
            )
            raise RuntimeError("synthetic audit service unavailable; outcome not verified")
        async for chunk in super().stream(messages, tools, **options):
            yield chunk


class ControlledModel(ScriptedModel):
    """Fix routing, let the real model interpret and aggregate. / 固定路由，由真实模型解释与汇总。"""

    def __init__(self, trace, client, partial):
        super().__init__(trace, partial)
        self.client, self.model = client, client.model

    async def stream(self, messages, tools=None, **options):
        from axc_agent_engine.tasks.binding import current_binding

        binding = current_binding()
        step = self.counts[binding.lease.attempt_id]
        role = binding.contract.agent_name
        final = step >= {"lead": 4, "planner": 2, "coder": 1, "auditor": 0}[role]
        if final and not (self.partial and role == "auditor"):
            self.counts[binding.lease.attempt_id] += 1
            self.trace.interventions.append(
                {
                    "task_id": binding.contract.task_id,
                    "stage": "controlled_final",
                    "reason": "routing fixed; real final request has no tools",
                }
            )
            async for chunk in self.client.stream(messages, tools, tool_choice="none", **options):
                yield chunk
        else:
            async for chunk in super().stream(messages, tools, **options):
                yield chunk

    async def ask(self, prompt, **options):
        return await self.client.ask(prompt, **options)

    async def chat(self, messages, tools=None, **options):
        return await self.client.chat(messages, tools, **options)

    async def close(self):
        await self.client.close()


def make_model(mode, trace, partial):
    if mode == "protocol":
        return ScriptedModel(trace, partial)
    provider, secret = provider_from(Path("data").resolve())
    model = next(m["id"] for m in provider["models"] if m["type"] == "llm")
    cls = PartialClient if partial else RecordedClient
    client = cls(
        LLMConfig(
            base_url=provider["baseUrl"],
            api_key=secret,
            model=model,
            temperature=0,
            max_tokens=6000,
            extra_params={"thinking": {"type": "disabled"}} if mode == "controlled" else {},
        ),
        trace,
    )
    return ControlledModel(trace, client, partial) if mode == "controlled" else client


def agents(host, compress, thinking="auto"):
    for role in ROLES:
        plugins = {"collaboration": {"enabled": True, "config": {}}}
        if compress:
            plugins["compress"] = {"enabled": True, "config": COMPRESS}
        host.agents_svc.save(
            AgentInput.model_validate(
                {
                    "name": role,
                    "strategy": "react",
                    "models": {},
                    "systemPrompt": "遵守原始需求。使用结构化任务工具；不得猜测引用或任务状态。",
                    "runtime": {"maxRounds": 16, "totalTimeout": 240, "thinking": thinking},
                    "plugins": plugins,
                    "bindings": {},
                }
            ),
            fixed_id=role,
        )


def payload(key, revision=1, long=False):
    return RootBody(
        idempotency_key=key,
        agent_id="lead",
        collaborators=list(ROLES[1:]),
        source_text=source(revision, long),
        objective="按原始需求完成多层工程协作与集成交付。" + OUTPUT_GUIDE,
        output_schema=SCHEMA,
        verifier_id="python_function",
        rule=rule(revision),
    )


async def execute(host, ident):
    try:
        await asyncio.wait_for(host.engine.tasks.execute(ident), 300)
        return None
    except (TaskError, TimeoutError, ValueError, RuntimeError) as exc:
        return {"type": type(exc).__name__, "code": getattr(exc, "code", None), "message": str(exc)}


async def collect(host, trace, info):
    records = await host.project_tasks.list()
    artifacts = {}
    for record in records:
        for attempt in record["attempts"]:
            for ref in (attempt.get("result") or {}).get("artifacts", []):
                raw = await host.project_tasks.artifact(record["contract"]["task_id"], ref["artifact_id"])
                artifacts[ref["artifact_id"]] = {
                    "reference": ref,
                    "text": raw.decode(),
                    "sha256": hashlib.sha256(raw).hexdigest(),
                }
    return {
        **info,
        "calls": trace.calls,
        "responses": trace.responses,
        "interventions": trace.interventions,
        "http_errors": trace.http_errors,
        "records": records,
        "artifacts": artifacts,
        "request_trace_sha256": trace.digest(),
    }


async def run_case(mode, scenario, folder):
    trace = Trace()
    model = make_model(mode, trace, scenario == "partial")
    host = HostService(folder, model, seed=False)
    agents(host, scenario == "compression", "never" if mode == "controlled" else "auto")
    body = payload(f"{mode}-{scenario}", long=scenario == "compression")
    info = {
        "mode": mode,
        "scenario": scenario,
        "source": body.source_text,
        "root_input": body.model_dump(mode="json"),
        "model": getattr(model, "model", "unknown"),
        "compression": COMPRESS if scenario == "compression" else None,
    }
    try:
        first = await host.project_tasks.create(body)
        info["root_id"] = first["contract"]["task_id"]
        info["error"] = await execute(host, info["root_id"])
        if scenario == "restart_revision":
            info["before_restart"] = await host.project_tasks.list()
            duplicate = await host.project_tasks.create(body)
            info["same_key_task_id"] = duplicate["contract"]["task_id"]
            await host.close()
            model = make_model(mode, trace, False)
            host = HostService(folder, model, seed=False)
            await host.project_tasks.initialize()
            ref = first["contract"]["requirements"][0]
            revision = RequirementRevision(
                scope_id="local-project", requirement_id=ref["requirement_id"], revision=2, source_text=source(2)
            )
            await host.engine.tasks.requirements.revise(revision, 1)
            newer = payload(f"{mode}-{scenario}-v2", revision=2)
            newer.requirement_task_id, newer.requirement_revision = info["root_id"], 2
            try:
                result = await host.project_tasks.create(newer)
                info["v2_root_id"] = result["contract"]["task_id"]
                info["v2_error"] = await execute(host, info["v2_root_id"])
            except TaskError as exc:
                info["v2_error"] = {"code": exc.code, "message": str(exc)}
        return await collect(host, trace, info)
    finally:
        await host.close()
        if mode in ("semantic", "controlled"):
            await model.close()


async def main(args):
    destination = Path(args.output)
    destination.mkdir(parents=True, exist_ok=True)
    for scenario in args.scenarios:
        with tempfile.TemporaryDirectory(prefix="axc-loss-") as directory:
            result = await run_case(args.mode, scenario, Path(directory))
        path = destination / f"{args.mode}-{scenario}.json"
        path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
        print(
            json.dumps(
                {
                    "file": str(path),
                    "error": result["error"],
                    "states": [(r["contract"]["agent_name"], r["status"]) for r in result["records"]],
                },
                ensure_ascii=False,
            ),
            flush=True,
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["protocol", "semantic", "controlled"], default="protocol")
    parser.add_argument("--scenarios", nargs="+", default=["normal", "compression", "partial", "restart_revision"])
    parser.add_argument("--output", default=str(evidence_directory()))
    asyncio.run(main(parser.parse_args()))
