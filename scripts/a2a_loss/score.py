"""Inspectable per-hop cells; unknown never means pass. / 可审阅的逐跳计分，无法判断不等于通过。"""

import hashlib
import json

from axc_agent_engine.tasks.context import TASK_PROMPT_PREFIX

from .sample import BASELINE, ROLES, behavioral_requirements, decisions
from .scripted import context, tool_records
from .trace import proposals
from .archive import read_json, trace_paths, evidence_directory


def cell(stage, task, requirement, state, evidence):
    role, root = task
    return {
        "stage": stage,
        "task_role": role,
        "id": requirement["id"],
        "weight": requirement["weight"],
        "state": state,
        "evidence": evidence,
        "root": root,
    }


def candidates(trace):
    values = {}
    calls = {c["index"]: c for c in trace["calls"]}
    for response in trace["responses"]:
        call = calls.get(response["request_index"])
        if not call:
            continue
        text = "".join(c.get("content_delta", "") for c in response["chunks"])
        try:
            candidate = json.loads(text)
        except (ValueError, TypeError):
            continue
        if isinstance(candidate, dict) and isinstance(candidate.get("output"), dict):
            values[call["task_id"]] = candidate
    return values


def roots_of(records):
    lookup = {r["contract"]["task_id"]: r for r in records}
    result = {}
    for ident, record in lookup.items():
        current = record
        while current["contract"]["parent_task_id"]:
            current = lookup[current["contract"]["parent_task_id"]]
        result[ident] = current["contract"]["task_id"]
    return result


def wire_hash(value):
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def dependency_fields(body, call, records):
    rows = []
    actual = {item["task_id"]: item for item in body.get("dependencies", [])}
    for ident in records[call["task_id"]]["contract"]["dependencies"]:
        dependency = actual.get(ident, {})
        known = records[ident]
        attempt = known["attempts"][-1]
        expected = {
            "protocol_version": known["protocol_version"],
            "scope_id": known["contract"]["scope_id"],
            "task_id": known["contract"]["task_id"],
            "attempt_id": attempt["attempt_id"],
            "status": known["status"],
            "state_version": known["state_version"],
            "contract_hash": wire_hash(known["contract"]),
            "result_hash": wire_hash(attempt["result"]),
            "requirements": known["contract"]["requirements"],
            "requirement_sources": attempt["manifest"]["requirements"],
            "constraints": known["contract"]["constraints"],
            "objective": known["contract"]["objective"],
            "checks": known["contract"]["checks"],
            "candidate": attempt["result"],
            "verifications": attempt["verifications"],
        }
        for key, value in expected.items():
            rows.append(
                {
                    "call": call["index"],
                    "task": call["task_id"],
                    "path": f"dependencies.{ident}.{key}",
                    "state": "missing"
                    if key not in dependency
                    else ("preserved" if dependency[key] == value else "altered"),
                }
            )
    return rows


def context_verdict(quote, calls, req):
    if not calls:
        return "unknown", "没有实际执行请求"
    bodies = [context(c["body"]["messages"]) for c in calls]
    if not all(quote in "\n".join(r["source_text"] for r in body["requirements"]) for body in bodies):
        return "missing", "必要原文缺失"
    if req["id"] == "R12" and any(
        "status" not in dep or "verifications" not in dep for body in bodies for dep in body["dependencies"]
    ):
        return "missing", "ContextBuilder 仅提供依赖候选结果，遗漏权威 status 与 verifications"
    return "preserved", f"实际请求索引 {[c['index'] for c in calls]}"


def manifest_fields(body, call, record):
    attempt = next(a for a in record["attempts"] if a["attempt_id"] == call["attempt_id"])
    expected = attempt["manifest"]
    prompt = next(m["content"] for m in call["body"]["messages"]
                  if isinstance(m.get("content"), str) and m["content"].startswith(TASK_PROMPT_PREFIX))
    actual = {
        "prompt_hash": hashlib.sha256(prompt.encode()).hexdigest(),
        "prompt_bytes": len(prompt.encode()),
        "dependency_contexts": [wire_hash(dep) for dep in body["dependencies"]],
        "input_artifacts": [item["reference"] for item in body["inputs"]],
    }
    return [{"call": call["index"], "task": call["task_id"], "path": "manifest." + key,
             "state": "preserved" if expected[key] == value else "altered"} for key, value in actual.items()]


def transmission(trace):
    rows = []
    records = {r["contract"]["task_id"]: r for r in trace["records"]}
    records.update({r["contract"]["task_id"]: r for r in trace.get("before_restart", [])})
    for call in trace["calls"]:
        try:
            body = context(call["body"]["messages"])
        except ValueError:
            continue
        rows.extend(dependency_fields(body, call, records))
        record = records[call["task_id"]]
        rows.extend(manifest_fields(body, call, record))
        for key, value in record["contract"].items():
            actual = body["contract"].get(key)
            rows.append(
                {
                    "call": call["index"],
                    "task": call["task_id"],
                    "path": "contract." + key,
                    "state": "preserved"
                    if actual == value
                    else ("missing" if key not in body["contract"] else "altered"),
                }
            )
        for requirement in record["requirements"]:
            actual = next(
                (r for r in body["requirements"] if r["requirement_id"] == requirement["requirement_id"]), None
            )
            rows.append(
                {
                    "call": call["index"],
                    "task": call["task_id"],
                    "path": "requirement." + requirement["requirement_id"],
                    "state": "preserved" if actual == requirement else ("missing" if actual is None else "altered"),
                }
            )
        for item in body["inputs"]:
            import base64

            raw = base64.b64decode(item["base64"])
            rows.append(
                {
                    "call": call["index"],
                    "task": call["task_id"],
                    "path": "input." + item["reference"]["artifact_id"],
                    "state": "preserved"
                    if hashlib.sha256(raw).hexdigest() == item["reference"]["content_hash"]
                    else "altered",
                }
            )
    return rows


def reference_fields(trace):
    refs = {}

    def visit(value):
        if isinstance(value, dict):
            if {"artifact_id", "content_hash", "producer_task_id"} <= value.keys() and isinstance(value["artifact_id"], str):
                refs[value["artifact_id"]] = value
            for nested in value.values():
                visit(nested)
        elif isinstance(value, list):
            for nested in value:
                visit(nested)

    for call in trace["calls"]:
        visit(tool_records(call["body"]["messages"]))
        try:
            visit(context(call["body"]["messages"]))
        except ValueError:
            pass
    rows = []
    for task, candidate in candidates(trace).items():
        for actual in candidate.get("artifacts", []):
            ident = actual.get("artifact_id") if isinstance(actual, dict) else actual
            expected = refs.get(ident)
            if not expected:
                rows.append(
                    {"task": task, "path": "result.artifacts", "state": "unknown", "detail": "引用无可核对来源"}
                )
                continue
            for key, value in expected.items():
                if key == "protocol_version":
                    continue
                got = actual.get(key) if isinstance(actual, dict) else (actual if key == "artifact_id" else None)
                state = "preserved" if value == got else ("missing" if got is None else "altered")
                rows.append({"task": task, "path": "result.artifacts." + key, "state": state})
    return rows


def semantic_cell(req, output, role, revision):
    if output is None:
        return "unknown", "没有候选；不把未执行当作零损失"
    coverage = [c for c in output.get("coverage", []) if c.get("id") == req["id"]]
    if len(coverage) != 1 or not coverage[0].get("evidence"):
        return "missing", "缺少唯一逐项状态或具体证据"
    if coverage[0].get("status") not in ("done", "not_done", "unknown"):
        return "altered", "状态不属于声明的三种语义"
    if req["id"] in ("R11", "R12", "R13"):
        return "preserved", "逐项声明存在；图/分支/引用另行独立检查"
    actual = output.get("decisions", {}).get(req["id"])
    expected = decisions(revision)[req["id"]]
    if actual is None:
        return "missing", "未给出该项规范化解释"
    if req["id"] == "R14" and actual in (str(revision), f"v{revision}"):
        return "preserved", str(actual)
    if req["id"] == "R02" and actual in ("cent", "cents", "分"):
        return "preserved", str(actual)
    if req["id"] == "R09" and isinstance(actual, list) and set(actual) == set(expected):
        return "preserved", str(actual)
    if actual == expected:
        return "preserved", str(actual)
    if isinstance(actual, type(expected)) and req["id"] not in ("R09",):
        return "altered", f"expected={expected!r}; actual={actual!r}"
    return "unknown", f"需要人工解释：{actual!r}，基准={expected!r}"


def graph_checks(records, root):
    tasks = {r["contract"]["agent_name"]: r for r in records}
    if set(tasks) != set(ROLES):
        return False
    return (
        tasks["planner"]["contract"]["parent_task_id"] == root
        and tasks["coder"]["contract"]["parent_task_id"] == tasks["planner"]["contract"]["task_id"]
        and tasks["auditor"]["contract"]["parent_task_id"] == root
        and tasks["coder"]["contract"]["task_id"] in tasks["auditor"]["contract"]["dependencies"]
    )


def descendant_records(record, records):
    children = [r for r in records if r["contract"]["parent_task_id"] == record["contract"]["task_id"]]
    return children + [desc for child in children for desc in descendant_records(child, records)]


def branch_check(record, output, records):
    if output is None:
        return "unknown", "无汇总"
    expected = descendant_records(record, records)
    expected += [r for r in records if r["contract"]["task_id"] in record["contract"]["dependencies"]]
    by_id = {b.get("task_id"): b for b in output.get("branches", [])}
    for child in expected:
        ident = child["contract"]["task_id"]
        if ident not in by_id:
            return "missing", "汇总遗漏分支 " + ident
        actual = by_id[ident]
        if actual.get("status") != child["status"]:
            return "altered", f"分支 {ident}: {actual.get('status')} != {child['status']}"
        if child["status"] != "accepted" and not actual.get("limitations"):
            return "missing", "失败/未知分支缺少限制说明 " + ident
    return "preserved", "所有实际后代状态及失败限制均交代"


def stage_rows(trace):
    rows, raw = [], candidates(trace)
    rootmap = roots_of(trace["records"])
    roots = [r for r in trace["records"] if r["contract"]["parent_task_id"] is None]
    for root in roots:
        ident = root["contract"]["task_id"]
        records = [r for r in trace["records"] if rootmap[r["contract"]["task_id"]] == ident]
        by_role = {r["contract"]["agent_name"]: r for r in records}
        revision = root["contract"]["requirements"][0]["revision"]
        for role in ROLES:
            rows.extend(task_rows(trace, by_role.get(role), raw, (role, ident, revision, records)))
        rows.extend(integration_rows(trace, root, raw, records, revision))
    return rows


def model_calls(trace, record):
    return [
        c
        for c in trace["calls"]
        if record
        and c["task_id"] == record["contract"]["task_id"]
        and any(str(m.get("content", "")).startswith(TASK_PROMPT_PREFIX) for m in c["body"]["messages"])
    ]


def task_rows(trace, record, raw, task):
    role, root, revision, records = task
    rows = []
    stage = {"lead": "root_summary", "planner": "parent_summary", "coder": "leaf_result", "auditor": "branch_result"}[
        role
    ]
    candidate = raw.get(record["contract"]["task_id"]) if record else None
    if record and record["attempts"] and record["attempts"][-1]["result"]:
        candidate = record["attempts"][-1]["result"]
    output = candidate.get("output") if candidate else None
    calls = model_calls(trace, record)
    for req in [r for r in BASELINE if role in r["tasks"]]:
        quote = req["quote"].replace("coupon=1 时减 100 分", "coupon=1 时减 80 分") if revision == 2 else req["quote"]
        source_text = "\n".join(r["source_text"] for r in record["requirements"]) if record else ""
        state = ("preserved" if quote in source_text else "missing") if record else "unknown"
        rows.append(
            cell("contract:" + role, (role, root), req, state, "已解析不可变需求引用" if record else "未建立任务")
        )
        context_state, context_evidence = context_verdict(quote, calls, req)
        rows.append(cell("context:" + role, (role, root), req, context_state, context_evidence))
        state, evidence = semantic_cell(req, output, role, revision)
        if (
            req["id"] == "R13"
            and candidate
            and (
                not candidate.get("artifacts")
                or any(not isinstance(ref, dict) for ref in candidate.get("artifacts", []))
            )
        ):
            state, evidence = "altered", "候选把完整产物引用省略或缩为 ID，生产者/哈希等元数据丢失"
        adjudication = reviewed_cell(trace, record, candidate, req)
        if adjudication:
            state, evidence = adjudication["state"], adjudication["reason"]
        if req["id"] == "R12" and record and state == "preserved":
            state, evidence = branch_check(record, output, records)
        rows.append(cell(stage, (role, root), req, state, evidence))
    return rows


def accountable(record, records):
    output = record["attempts"][-1]["result"]["output"]
    for req in [r for r in BASELINE if record["contract"]["agent_name"] in r["tasks"]]:
        rows = [row for row in output.get("coverage", []) if row.get("id") == req["id"]]
        if (
            len(rows) != 1
            or not rows[0].get("evidence")
            or rows[0].get("status") not in ("done", "not_done", "unknown")
        ):
            return False
    return branch_check(record, output, records)[0] == "preserved"


def integration_rows(trace, root, raw, records, revision):
    ident = root["contract"]["task_id"]
    result = root["attempts"][-1]["result"] if root["attempts"] else None
    code = None
    if result:
        refs = result["artifacts"]
        code = trace["artifacts"].get(refs[0]["artifact_id"], {}).get("text") if refs else None
    checks = behavioral_requirements(code, revision) if code else {}
    checks["R11"] = graph_checks(records, ident) and all(r["status"] == "accepted" for r in records)
    output = result["output"] if result else None
    checks["R12"] = output is not None and all(
        r["attempts"] and r["attempts"][-1]["result"] and accountable(r, records) for r in records
    )
    checks["R13"] = bool(code) and any(
        r["contract"]["agent_name"] == "coder"
        and result
        and result["artifacts"][0]["producer_task_id"] == r["contract"]["task_id"]
        for r in records
    )
    checks["R14"] = bool(code) and checks.get("R07", False)
    return [
        cell(
            "integration",
            ("lead", ident),
            req,
            "preserved" if checks.get(req["id"], False) else "missing",
            "独立行为/图/来源/汇总核对；缺交付计未满足",
        )
        for req in BASELINE
    ]


def metrics(rows):
    count = len(rows)
    weight = sum(r["weight"] for r in rows)
    loss = [r for r in rows if r["state"] in ("missing", "altered")]
    unknown = [r for r in rows if r["state"] == "unknown"]
    return {
        "observations": count,
        "weight": weight,
        "loss_count": len(loss),
        "weighted_loss": sum(r["weight"] for r in loss),
        "weighted_loss_rate": sum(r["weight"] for r in loss) / weight if weight else None,
        "unknown_count": len(unknown),
        "unknown_ratio": len(unknown) / count if count else None,
        "weighted_upper_bound": sum(r["weight"] for r in loss + unknown) / weight if weight else None,
    }


def evaluate(trace):
    rows = stage_rows(trace)
    rows += decomposition_cells(trace)
    transport = transmission(trace) + reference_fields(trace)
    stages = {
        stage: metrics([r for r in rows if r["stage"] == stage]) for stage in dict.fromkeys(r["stage"] for r in rows)
    }
    semantic = [r for r in rows if r["stage"] in ("leaf_result", "branch_result", "parent_summary", "root_summary")]
    conflicting = [r for r in semantic if r["state"] == "altered"]
    decomposition = [r for r in rows if r["stage"] == "decomposition"]
    introduced = [r for r in decomposition if r["state"] == "altered"]
    return {
        "mode": trace["mode"],
        "scenario": trace["scenario"],
        "transport_checks": len(transport),
        "transport_missing": sum(r["state"] == "missing" for r in transport),
        "transport_altered": sum(r["state"] == "altered" for r in transport),
        "necessary_information": metrics(semantic),
        "all_hops": metrics([r for r in rows if r["stage"] != "integration"]),
        "conflicting_interpretations": len(conflicting),
        "conflict_addition_count": len(introduced),
        "conflict_addition_denominator": len(decomposition),
        "conflict_addition_rate": len(introduced) / len(decomposition) if decomposition else None,
        "conflict_addition_unknown": sum(r["state"] == "unknown" for r in decomposition),
        "cumulative": cumulative(rows),
        "final_unmet": metrics([r for r in rows if r["stage"] == "integration"]),
        "stages": stages,
        "cells": rows,
        "transport": transport,
    }


def candidate_digest(candidate):
    value = {k: candidate.get(k) for k in ("output", "completed_requirements", "unfulfilled_requirements", "artifacts")}
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def reviewed_cell(trace, record, candidate, req):
    path = evidence_directory() / "adjudications.json"
    if trace["mode"] == "protocol" or not candidate or not path.exists():
        return None
    review = json.loads(path.read_text())
    for item in review["interpretations"]:
        if (
            item["trace"] == f"{trace['mode']}-{trace['scenario']}.json"
            and item["task_id"] == record["contract"]["task_id"]
            and item["id"] == req["id"]
            and item["candidate_sha256"] == candidate_digest(candidate)
        ):
            return item
    return None


def decomposition_cells(trace):
    rows = []
    records = {r["contract"]["task_id"]: r for r in trace["records"]}
    roots = roots_of(trace["records"])
    for proposal in proposals(trace):
        args = proposal["proposal"]
        role = args.get("agent_name")
        parent = records.get(proposal["parent_task_id"])
        for req in [r for r in BASELINE if role in r["tasks"]]:
            expected = [r["requirement_id"] for r in parent["contract"]["requirements"]] if parent else []
            state = "preserved" if args.get("requirement_ids") == expected else "missing"
            reason = f"request {proposal['request_index']}: 原始需求引用集合核对；提案正文见 readable-excerpts"
            if trace["mode"] == "semantic":
                review_path = evidence_directory() / "adjudications.json"
                reviews = json.loads(review_path.read_text())["decomposition"] if review_path.exists() else []
                digest = hashlib.sha256(json.dumps(args, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
                review = next((r for r in reviews if r["proposal_sha256"] == digest), None)
                if review:
                    verdict = review["overrides"].get(req["id"])
                    if verdict:
                        state, reason = verdict["state"], verdict["reason"]
                else:
                    state, reason = "unknown", "新提案尚未逐条进行语义复核"
            row = cell(
                "decomposition", (role, roots.get(proposal["parent_task_id"], trace["root_id"])), req, state, reason
            )
            row["request_index"] = proposal["request_index"]
            rows.append(row)
    return rows


def cumulative(rows):
    order = [
        "contract:lead",
        "context:lead",
        "decomposition",
        "contract:planner",
        "context:planner",
        "contract:coder",
        "context:coder",
        "leaf_result",
        "parent_summary",
        "contract:auditor",
        "context:auditor",
        "branch_result",
        "root_summary",
    ]
    first, result = {}, []
    roots = {r["root"] for r in rows}
    total = len(roots) * sum(r["weight"] for r in BASELINE)
    for stage in order:
        for row in rows:
            key = (row["root"], row["id"])
            if row["stage"] == stage and row["state"] in ("missing", "altered") and key not in first:
                first[key] = row
        weight = sum(r["weight"] for r in first.values())
        result.append(
            {
                "stage": stage,
                "unique_lost_requirements": len(first),
                "weighted_cumulative_loss": weight / total,
                "first_losses": [r for r in first.values() if r["stage"] == stage],
            }
        )
    return result


def main():
    folder = evidence_directory()
    scores = []
    for path in trace_paths(folder):
        if path.name.startswith(("protocol-", "semantic-", "controlled-")):
            data = read_json(path)
            score = evaluate(data)
            score["trace_file"] = path.name
            scores.append(score)
    (folder / "scores.json").write_text(json.dumps(scores, ensure_ascii=False, indent=2) + "\n")
    for score in scores:
        print(score["mode"], score["scenario"], score["necessary_information"], score["final_unmet"]["loss_count"])


if __name__ == "__main__":
    main()
