"""Extract proposed contracts and readable candidates for review. / 导出提案与候选供人工审阅。"""

import json

from .score import candidates
from .trace import proposals
from .archive import read_json, trace_paths, evidence_directory


def main():
    folder = evidence_directory()
    result = {}
    for path in trace_paths(folder):
        if path.name.startswith(("semantic-", "controlled-")):
            trace = read_json(path)
            result[path.name] = {
                "proposals": proposals(trace),
                "candidates": candidates(trace),
                "errors": [
                    {"task": r["contract"]["task_id"], "status": r["status"], "reason": r["reason"]}
                    for r in trace["records"]
                ],
            }
    (folder / "readable-excerpts.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    for name, data in result.items():
        print(name)
        for p in data["proposals"]:
            args = p["proposal"]
            print(
                p["request_index"],
                p["parent_agent"],
                args.get("agent_name"),
                args.get("objective"),
                args.get("constraints"),
            )


if __name__ == "__main__":
    main()
