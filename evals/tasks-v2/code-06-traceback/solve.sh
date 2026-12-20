#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
from pathlib import Path
p = Path("etl/parse.py"); s = p.read_text()
s = s.replace("    try:\n        return float(s)",
              "    s = s.replace(\"\\u00a0\", \"\").replace(\" \", \"\").replace(\"\\u2212\", \"-\").replace(\",\", \".\")\n    try:\n        return float(s)")
p.write_text(s)
EOF
python3 -m etl data/input.csv out/report.json
