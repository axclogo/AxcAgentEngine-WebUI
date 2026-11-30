"""Deterministic transport probe, not a semantic model score. / 确定性传输探针，不冒充模型语义评分。"""

import json

from axc_agent_engine.tasks.tool_context import PERSISTENT_TOOL_RESULTS_PREFIX

from axc_agent_engine.tasks.context import TASK_PROMPT_PREFIX
import re
from dataclasses import asdict
from collections import defaultdict

from axc_agent_engine.core.schema import LLMResponse, LLMMessage, LLMStreamChunk
from axc_agent_engine.tasks.binding import current_binding
from axc_agent_engine.tasks.context_encoding import decode_context
from server.models import FixtureModel
from .sample import BASELINE, SCHEMA, OUTPUT_GUIDE, decisions


def context(messages):
    for message in messages:
        value = message.get("content")
        if isinstance(value, str) and value.startswith(TASK_PROMPT_PREFIX):
            return decode_context(json.loads(value.split("\n")[-1]))
    raise ValueError("actual model request lost immutable task context")


def tool_records(messages):
    items = {}
    decoder = json.JSONDecoder()
    documents = {}
    if any(str(m.get("content", "")).startswith(TASK_PROMPT_PREFIX) for m in messages):
        documents["task_context"] = context(messages)
    for message in messages:
        text = message.get("content")
        if not isinstance(text, str):
            continue
        if text.startswith(PERSISTENT_TOOL_RESULTS_PREFIX + "{"):
            body = decode_context(json.loads(text.split("\n", 1)[1]), documents)
            for record in body["records"]:
                value = record["value"]
                items[json.dumps(value, sort_keys=True)] = value
            continue
        starts = [0] if message.get("role") == "tool" else []
        if text.startswith(PERSISTENT_TOOL_RESULTS_PREFIX):
            starts += [m.end() for m in re.finditer(r"(?:^|\n)- (?:delegate_task|wait_task|inspect_task|publish_task_artifact): ", text)]
        for start in starts:
            try:
                value, _ = decoder.raw_decode(text[start:])
                value = decode_context(value, documents)
            except ValueError:
                continue
            if isinstance(value, dict):
                key = json.dumps(value, sort_keys=True)
                items[key] = value
    return list(items.values())


class ScriptedModel(FixtureModel):
    def __init__(self, trace, partial=False):
        self.trace, self.partial = trace, partial
        self.counts = defaultdict(int)

    async def ask(self, prompt, **options):
        index = self.trace.request({"messages": [{"role": "user", "content": prompt}], **options})
        value = "工具历史已压缩；状态与引用以持久工具结果为准。"
        self.trace.response(index, [{"content_delta": value}])
        return value

    async def chat(self, messages, tools=None, **options):
        index = self.trace.request({"messages": messages, "tools": tools, **options})
        response = LLMResponse(message=LLMMessage(content="历史摘要：讨论过计价；细节请以不可变契约为准。"))
        self.trace.response(index, [asdict(response)])
        return response

    async def stream(self, messages, tools=None, **options):
        index = self.trace.request({"messages": messages, "tools": tools, **options})
        binding = current_binding()
        contract = binding.contract
        step = self.counts[binding.lease.attempt_id]
        self.counts[binding.lease.attempt_id] += 1
        body = context(messages)
        if self.partial and contract.agent_name == "auditor":
            raise RuntimeError("synthetic audit service unavailable; outcome not verified")
        name, payload = self.action(contract, body, tool_records(messages), step)
        if name:
            chunk = LLMStreamChunk(
                tool_call_delta={
                    "index": 0,
                    "id": f"call-{step}",
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(payload, ensure_ascii=False)},
                },
                finish_reason="tool_calls",
            )
        else:
            chunk = LLMStreamChunk(content_delta=json.dumps(payload, ensure_ascii=False))
        self.trace.response(index, [asdict(chunk)])
        yield chunk

    def action(self, contract, body, records, step):
        role = contract.agent_name
        root = contract.task_id.split(".")[0]
        revision = contract.requirements[0].revision
        if role in ("lead", "planner") and step == 0:
            child = "planner" if role == "lead" else "coder"
            return "delegate_task", self.proposal(contract, root, child)
        if role in ("lead", "planner") and step == 1:
            return "wait_task", {"task_id": root + (".planner" if role == "lead" else ".coder"), "timeout_seconds": 30}
        if role == "lead" and step == 2:
            return "delegate_task", self.proposal(contract, root, "auditor")
        if role == "lead" and step == 3:
            return "wait_task", {"task_id": root + ".auditor", "timeout_seconds": 30}
        if role == "coder" and step == 0:
            discount = 100 if revision == 1 else 80
            code = f"def charge(weight_units, remote, island, coupon):\n    return 199+25*weight_units+299*remote+200*island-{discount}*coupon\n"
            return "publish_task_artifact", {"content": code, "media_type": "text/x-python"}
        return None, self.candidate(contract, body, records)

    def proposal(self, contract, root, child):
        return {
            "task_id": root + "." + child,
            "idempotency_key": root + "." + child,
            "agent_name": child,
            "objective": f"负责 {child} 的适用原始要求。" + OUTPUT_GUIDE,
            "requirement_ids": [r.requirement_id for r in contract.requirements],
            "output_schema": SCHEMA,
            "dependencies": [root + ".coder"] if child == "auditor" else [],
            "checks": [check.model_dump(mode="json") for check in contract.checks],
        }

    def candidate(self, contract, body, records):
        delivered = [r for r in records if r.get("status") in ("accepted", "blocked", "failed")]
        branches = [
            {"task_id": r["contract"]["task_id"], "status": r["status"], "limitations": r["reason"]} for r in delivered
        ]
        for record in delivered:
            result = record["attempts"][-1]["result"] if record["attempts"] else None
            if result:
                branches.extend(result["output"].get("branches", []))
        branches.extend(
            {"task_id": r["task_id"], "status": r["status"], "limitations": "独立验收记录已包含在依赖上下文"}
            for r in body["dependencies"]
        )
        refs = [r for r in records if "artifact_id" in r]
        results = [r["candidate"] for r in body["dependencies"]] + [r["attempts"][-1]["result"] for r in delivered if r["attempts"] and r["attempts"][-1]["result"]]
        if not refs:
            refs = next((r["artifacts"] for r in results if r["artifacts"]), [])
        applicable = [r for r in BASELINE if contract.agent_name in r["tasks"]]
        values = decisions(contract.requirements[0].revision)
        coverage = [{"id": r["id"], "status": "done", "evidence": str(values[r["id"]])} for r in applicable]
        if any(b["status"] != "accepted" for b in branches):
            coverage = [{**r, "status": "not_done"} if r["id"] == "R11" else r for r in coverage]
        return {
            "output": {
                "decisions": {r["id"]: values[r["id"]] for r in applicable},
                "coverage": coverage,
                "branches": branches,
            },
            "completed_requirements": [r.requirement_id for r in contract.requirements],
            "unfulfilled_requirements": [],
            "artifacts": refs,
        }
