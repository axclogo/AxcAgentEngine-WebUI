"""Lossless evidence compression with content hashes. / 无损压缩证据并保留内容哈希。"""

import gzip
import hashlib
import json
import os
import tempfile
from pathlib import Path


def evidence_directory():
    """Keep generated diagnostics outside the repository. / 生成的诊断数据默认放仓库之外。"""
    return Path(os.environ.get("AXC_A2A_EVIDENCE_DIR", str(Path(tempfile.gettempdir()) / "axc-a2a-loss-evidence")))


def read_json(path):
    path = Path(path)
    if not path.exists() and Path(str(path) + ".gz").exists():
        path = Path(str(path) + ".gz")
    raw = gzip.decompress(path.read_bytes()) if path.suffix == ".gz" else path.read_bytes()
    return json.loads(raw)


def trace_paths(folder):
    return [p for p in sorted(folder.glob("*.json*")) if p.name.startswith(("protocol-", "semantic-", "controlled-"))]


def main():
    folder = evidence_directory()
    inventory = []
    for path in sorted(folder.rglob("*.json")):
        if path.name.startswith(("protocol-", "semantic-", "controlled-", "legacy-", "supplement-")):
            raw = path.read_bytes()
            zipped = gzip.compress(raw, mtime=0)
            target = path.with_suffix(".json.gz")
            target.write_bytes(zipped)
            assert gzip.decompress(target.read_bytes()) == raw
            inventory.append(
                {
                    "file": str(target.relative_to(folder)),
                    "raw_sha256": hashlib.sha256(raw).hexdigest(),
                    "raw_bytes": len(raw),
                    "compressed_bytes": len(zipped),
                }
            )
            path.unlink()
    (folder / "archive-manifest.json").write_text(json.dumps(inventory, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
