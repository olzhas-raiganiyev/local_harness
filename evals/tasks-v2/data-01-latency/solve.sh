#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
import json, math, re
from pathlib import Path
rx = re.compile(r"^\S+ \S+ (\w+) (\S+) (\d{3}) (\d+)ms$")
acc = {}
for f in sorted(Path("logs").glob("*.log")):
    for line in f.read_text().splitlines():
        m = rx.match(line)
        if not m:
            continue
        path = "/".join(":id" if seg.isdigit() else seg for seg in m[2].split("/"))
        acc.setdefault(f"{m[1]} {path}", []).append((int(m[3]), int(m[4])))
rep = {}
for k, v in acc.items():
    lat = sorted(ms for _, ms in v)
    rep[k] = {"count": len(v), "error_rate": round(sum(s >= 500 for s, _ in v) / len(v), 4), "p95_ms": lat[math.ceil(0.95 * len(lat)) - 1]}
Path("report.json").write_text(json.dumps(rep, indent=2, sort_keys=True))
EOF
