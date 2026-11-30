"""Record only synthetic model bodies, never HTTP credentials. / 仅记录合成请求正文，不记录 HTTP 凭证。"""

import hashlib
import json
from dataclasses import asdict

from axc_agent_engine.tasks.binding import current_binding
from server.models import CompatibleClient


def clone(value):
    return json.loads(json.dumps(value, ensure_ascii=False))


def identity():
    binding = current_binding()
    return (
        {
            "task_id": binding.contract.task_id,
            "attempt_id": binding.lease.attempt_id,
            "agent": binding.contract.agent_name,
        }
        if binding
        else {"task_id": None, "agent": "utility"}
    )


class Trace:
    def __init__(self):
        self.calls = []
        self.responses = []
        self.interventions = []
        self.http_errors = []

    def request(self, body):
        item = {**identity(), "index": len(self.calls), "body": clone(body)}
        self.calls.append(item)
        return item["index"]

    def response(self, index, chunks):
        self.responses.append({"request_index": index, "chunks": chunks})

    def digest(self):
        raw = json.dumps(self.calls, sort_keys=True, ensure_ascii=False).encode()
        return hashlib.sha256(raw).hexdigest()


class RecordedClient(CompatibleClient):
    def __init__(self, config, trace):
        super().__init__(config)
        self.trace = trace

    async def _get_client(self):
        client = await super()._get_client()
        if self._capture_error not in client.event_hooks["response"]:
            client.event_hooks["response"].append(self._capture_error)
        return client

    async def _capture_error(self, response):
        if response.status_code >= 400:
            await response.aread()
            self.trace.http_errors.append({"status": response.status_code, "body": response.text})

    def _build_payload(self, messages, tools=None, **kwargs):
        payload = super()._build_payload(messages, tools, **kwargs)
        if kwargs.get("tool_choice"):
            payload["tool_choice"] = kwargs["tool_choice"]
        self.trace.request(payload)
        return payload

    async def chat(self, messages, tools=None, **options):
        index = len(self.trace.calls)
        response = await super().chat(messages, tools, **options)
        self.trace.response(index, [asdict(response)])
        return response

    async def stream(self, messages, tools=None, **options):
        chunks = []
        start = len(self.trace.calls)
        try:
            async for chunk in super().stream(messages, tools, **options):
                chunks.append(asdict(chunk))
                yield chunk
        finally:
            self.trace.response(start, chunks)


def proposals(trace):
    values = []
    calls = {c["index"]: c for c in trace["calls"]}
    for response in trace["responses"]:
        fragments = {}
        for chunk in response["chunks"]:
            delta = chunk.get("tool_call_delta")
            if not delta:
                continue
            for part in delta.get("tool_calls", [delta]):
                entry = fragments.setdefault(part.get("index", 0), {"name": "", "arguments": ""})
                function = part.get("function") or {}
                entry["name"] += function.get("name", "")
                entry["arguments"] += function.get("arguments", "")
        for value in fragments.values():
            if value["name"] != "delegate_task":
                continue
            try:
                args = json.loads(value["arguments"])
            except ValueError:
                args = {"unparseable_arguments": value["arguments"]}
            call = calls[response["request_index"]]
            values.append(
                {
                    "request_index": response["request_index"],
                    "parent_task_id": call["task_id"],
                    "parent_agent": call["agent"],
                    "proposal": args,
                }
            )
    return values
