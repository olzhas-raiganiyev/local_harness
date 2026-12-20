#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'PY'
import json
from pathlib import Path
pairs = json.loads('[["etl/load.py", "\\"amount\\": row[\\"Amount\\"],", "\\"amount\\": row[\\"amount\\"],"], ["etl/clean.py", "amount = float(r[\\"amount\\"])", "amount = float(r[\\"amount\\"].replace(\\",\\", \\"\\"))"], ["etl/enrich.py", "region = regions[r[\\"country\\"]]", "region = regions[r[\\"country\\"].strip().upper()]"], ["etl/aggregate.py", "    for name, amounts in groups.items():\\n", "    for name, amounts in groups.items():\\n        if not amounts:\\n            continue\\n"], ["etl/render.py", "{s[\'avrage\']:>14.2f}", "{s[\'average\']:>14.2f}"], ["etl/write.py", "    p = Path(path)\\n", "    p = Path(path)\\n    p.parent.mkdir(parents=True, exist_ok=True)\\n"]]')
for path, old, new in pairs:
    p = Path(path); s = p.read_text(encoding='utf-8')
    assert s.count(old) == 1, (path, old)
    p.write_text(s.replace(old, new), encoding='utf-8')
PY
