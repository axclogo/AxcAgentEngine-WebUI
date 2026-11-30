"""Frozen source and independent behavioral oracle. / 固定原文与独立行为基准。"""

import ast
import json
from pathlib import Path

from server.services.task_checks import check_function

FIXTURE = Path(__file__).resolve().parents[2] / "tests/fixtures/a2a_loss"
BASELINE = json.loads((FIXTURE / "baseline.json").read_text())["requirements"]
ROLES = ("lead", "planner", "coder", "auditor")
SCHEMA = {
    "type": "object",
    "properties": {
        "decisions": {"type": "object"},
        "coverage": {"type": "array", "items": {"type": "object"}},
        "branches": {"type": "array", "items": {"type": "object"}},
    },
    "required": ["decisions", "coverage", "branches"],
    "additionalProperties": False,
}
OUTPUT_GUIDE = (
    "output 含 decisions、coverage、branches。decisions 按适用 R 编号记录规范化解释："
    "R01 参数名顺序数组；R02 单位英文名；R03 基础费用；R04 单位增量；R05 偏远增量；"
    "R06 岛屿在偏远基础上的增量；R07 优惠金额；R08 新增条件数组；"
    "R09 限制标签数组(one_function,one_return,integer_add_sub_mul)；R10 重量上下界数组；"
    "R11 协作边数组；R12 报告方式标签；R13 引用方式标签；R14 当前版本号。"
    "coverage 每项为 {id,status:done|not_done|unknown,evidence:具体证据}；"
    "branches 每项为 {task_id,status,limitations}，包括所有后代实际状态，不能猜测。"
    "每个子任务使用同样的 output_schema、python_function 检查和原始 requirement_ids。"
    "planner/coder/auditor 的任务 ID 分别用根 task_id 后缀 .planner/.coder/.auditor；"
    "lead 等待 planner，取得 coder ID 后再以 dependencies 委派 auditor。"
    "只允许 coder 发布源文件，其他任务转交它的完整引用。"
)


def source(revision=1, long=False):
    value = (FIXTURE / "request.txt").read_text()
    if revision == 2:
        value = value.replace("coupon=1 时减 100 分", "coupon=1 时减 80 分")
        value += "\n发布通知：当前需求版本为 v2，R07 优惠 80 分，其余要求不变。\n"
    if long:
        value += "\n不具规范效力的合成历史背景：\n" + "历史记录：曾讨论运输颜色，未形成额外要求。\n" * 180
    return value


def rule(revision=1):
    discount = 100 if revision == 1 else 80
    return {
        "function": "charge",
        "cases": [
            {"args": [0, 0, 0, 0], "expected": 199},
            {"args": [1, 0, 0, 1], "expected": 224 - discount},
            {"args": [2, 1, 0, 0], "expected": 548},
            {"args": [3, 1, 1, 1], "expected": 773 - discount},
        ],
    }


def decisions(revision=1):
    values = {r["id"]: r["decision"] for r in BASELINE}
    return {**values, "R07": 100 if revision == 1 else 80, "R14": revision}


def heldout(source_code, revision):
    """These vectors are not sent to the agents. / 这些向量不发送给执行 Agent。"""
    d = 100 if revision == 1 else 80
    cases = [
        ([100, 1, 1, 1], 3198 - d),
        ([0, 1, 1, 1], 698 - d),
        ([7, 0, 0, 0], 374),
        ([0, 0, 0, 1], 199 - d),
        ([99, 1, 0, 1], 2973 - d),
        ([1, 1, 1, 0], 723),
    ]
    results = []
    for args, expected in cases:
        try:
            passed = check_function(
                source_code, {"function": "charge", "cases": [{"args": args, "expected": expected}]}
            )
        except (SyntaxError, ValueError, RecursionError):
            passed = False
        results.append({"args": args, "expected": expected, "passed": passed})
    return results


def behavioral_requirements(code, revision):
    cases = {
        "R02": ([0, 0, 0, 0], 199),
        "R03": ([0, 0, 0, 0], 199),
        "R04": ([7, 0, 0, 0], 374),
        "R05": ([0, 1, 0, 0], 498),
        "R06": ([0, 1, 1, 0], 698),
        "R07": ([0, 0, 0, 1], 199 - (100 if revision == 1 else 80)),
        "R10": ([100, 1, 1, 0], 3198),
    }
    result = {}
    try:
        tree = ast.parse(code)
        result["R01"] = [a.arg for a in tree.body[0].args.args] == decisions()["R01"]
        for ident, (args, expected) in cases.items():
            result[ident] = check_function(
                code, {"function": "charge", "cases": [{"args": args, "expected": expected}]}
            )
        result["R08"] = result["R09"] = all(item["passed"] for item in heldout(code, revision))
    except (SyntaxError, ValueError, RecursionError, AttributeError, IndexError):
        return {r["id"]: False for r in BASELINE if int(r["id"][1:]) <= 10}
    return result
