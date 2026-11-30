"""Independent Python execution over the entire specified finite domain. / 独立 Python 执行覆盖全部有限有效域。"""

import asyncio
import json
import sys
import tempfile
from pathlib import Path

from server.services.task_checks import check_function
from .sample import rule


def vectors(revision):
    cases = []
    for weight in range(101):
        for remote, island in ((0, 0), (1, 0), (1, 1)):
            for coupon in (0, 1):
                surcharge = 499 if island else (299 if remote else 0)
                discount = (100 if revision == 1 else 80) if coupon else 0
                cases.append(
                    {"args": [weight, remote, island, coupon], "expected": 199 + 25 * weight + surcharge - discount}
                )
    return cases


async def verify(code, revision):
    if not check_function(code, rule(revision)):
        raise ValueError("Unsafe or noncompliant source; no Python execution")
    cases = vectors(revision)
    with tempfile.TemporaryDirectory(prefix="axc-loss-python-") as folder:
        source = Path(folder) / "charge.py"
        source.write_text(code)
        program = (
            'import json,runpy,sys; fn=runpy.run_path(sys.argv[1])["charge"]; '
            'cases=json.load(sys.stdin); print(json.dumps([fn(*c["args"]) for c in cases]))'
        )
        process = await asyncio.create_subprocess_exec(
            sys.executable,
            "-I",
            "-c",
            program,
            str(source),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, stderr = await asyncio.wait_for(process.communicate(json.dumps(cases).encode()), 10)
        if process.returncode:
            raise RuntimeError(stderr.decode())
        actual = json.loads(stdout)
    mismatches = [
        dict(case, actual=value) for case, value in zip(cases, actual, strict=True) if value != case["expected"]
    ]
    return {
        "cases": len(cases),
        "mismatches": mismatches,
        "passed": not mismatches,
        "execution": "CPython -I subprocess",
    }


async def main():
    from .archive import read_json, trace_paths, evidence_directory

    folder = evidence_directory()
    checks = []
    for path in trace_paths(folder):
        trace = read_json(path)
        if not trace.get("mode") in ("protocol", "semantic", "controlled"):
            continue
        for record in trace["records"]:
            if record["contract"]["parent_task_id"] or not record["attempts"]:
                continue
            result = record["attempts"][-1]["result"]
            if not result or not result["artifacts"]:
                continue
            code = trace["artifacts"][result["artifacts"][0]["artifact_id"]]["text"]
            check = await verify(code, record["contract"]["requirements"][0]["revision"])
            checks.append({"trace": path.name, "task_id": record["contract"]["task_id"], **check})
    (folder / "behavior.json").write_text(json.dumps(checks, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(checks, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
