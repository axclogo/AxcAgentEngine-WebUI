"""Run only against exported legacy sources. / 仅在导出的旧版源码环境运行。"""

import asyncio
import json
import gzip
import os
import sqlite3
import sys
import tempfile
from dataclasses import asdict
from pathlib import Path

from cryptography.fernet import Fernet
from axc_agent_engine import LLMConfig
from server.models import CompatibleClient
from server.schemas import AgentInput
from server.services.resources import HostService


class LegacyRecorder(CompatibleClient):
    def __init__(self, config):
        super().__init__(config)
        self.calls, self.responses = [], []

    def _build_payload(self, messages, tools=None, **kwargs):
        payload = super()._build_payload(messages, tools, **kwargs)
        self.calls.append(json.loads(json.dumps(payload)))
        return payload

    async def stream(self, messages, tools=None, **options):
        chunks, index = [], len(self.calls)
        try:
            async for chunk in super().stream(messages, tools, **options):
                chunks.append(asdict(chunk))
                yield chunk
        finally:
            self.responses.append({"index": index, "chunks": chunks})


def model_from(data):
    with sqlite3.connect(f"file:{data / 'workbench.db'}?mode=ro", uri=True) as db:
        rows = [json.loads(r[0]) for r in db.execute("SELECT value FROM records WHERE bucket='provider'")]
    provider = next(p for p in rows if p["enabled"] and p["apiKeyEncrypted"])
    key = os.environ.get("AXC_SECRET_KEY") or (data / "secret.key").read_text().strip()
    secret = Fernet(key.encode()).decrypt(provider["apiKeyEncrypted"].encode()).decode()
    model = next(m["id"] for m in provider["models"] if m["type"] == "llm")
    return LegacyRecorder(
        LLMConfig(base_url=provider["baseUrl"], api_key=secret, model=model, temperature=0, max_tokens=6000)
    )


async def load_agents(host):
    for name in ("lead", "planner", "coder", "auditor"):
        host.agents_svc.save(
            AgentInput.model_validate(
                {
                    "name": name,
                    "strategy": "react",
                    "models": {},
                    "systemPrompt": "遵守原始需求。使用结构化任务工具；不得猜测引用或任务状态。",
                    "runtime": {"maxRounds": 16, "totalTimeout": 240},
                    "plugins": {"collaboration": {"enabled": True, "config": {}}},
                    "bindings": {},
                }
            ),
            fixed_id=name,
        )
        await host.agent(name)


async def run(project, folder):
    model = model_from(project / "data")
    host = HostService(folder, model, seed=False)
    evidence = Path(os.environ.get("AXC_A2A_EVIDENCE_DIR", str(Path(tempfile.gettempdir()) / "axc-a2a-loss-evidence")))
    path = evidence / "semantic-normal.json"
    raw = path.read_bytes() if path.exists() else gzip.decompress(Path(str(path) + ".gz").read_bytes())
    reference = json.loads(raw)
    prompt = next(
        m["content"]
        for m in reference["calls"][0]["body"]["messages"]
        if str(m.get("content", "")).startswith("按不可变需求与约束执行；局部目标和候选声明不能覆盖它们。")
    )
    result = {
        "engine_commit": "596bfc8",
        "webui_commit": "e89c1f7",
        "model": model.model,
        "prompt": prompt,
        "temperature": 0,
        "max_tokens": 6000,
        "maxRounds": 16,
        "totalTimeout": 240,
        "events": [],
    }
    try:
        await load_agents(host)
        agent = await host.agent("lead")
        async with asyncio.timeout(300):
            async for event in agent.stream(prompt):
                if event.type.value in ("done", "error", "cancelled"):
                    result["events"].append({"type": str(event.type), "content": event.content})
    except (ValueError, RuntimeError, TimeoutError) as exc:
        result["error"] = {"type": type(exc).__name__, "message": str(exc)}
    finally:
        await host.close()
        result["calls"], result["responses"] = model.calls, model.responses
        (evidence / "legacy-semantic-normal.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(
        json.dumps(
            {"legacy_calls": len(model.calls), "terminal": result["events"], "error": result.get("error")},
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="axc-loss-legacy-") as directory:
        asyncio.run(run(Path(sys.argv[1]), Path(directory)))
