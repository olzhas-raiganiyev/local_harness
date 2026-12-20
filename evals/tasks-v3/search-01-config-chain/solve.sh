#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'PY'
import json
from pathlib import Path
d = json.loads('{"files": {"answer.json": "{\\n  \\"billing/prod\\": {\\n    \\"timeout_ms\\": 12000,\\n    \\"retries\\": 3\\n  },\\n  \\"search/staging\\": {\\n    \\"timeout_ms\\": 1500,\\n    \\"retries\\": 2\\n  },\\n  \\"notify/prod\\": {\\n    \\"timeout_ms\\": 4000,\\n    \\"retries\\": 4\\n  }\\n}\\n"}, "remove": []}')
for rel, text in d['files'].items():
    p = Path(rel); p.parent.mkdir(parents=True, exist_ok=True); p.write_text(text, encoding='utf-8')
for rel in d['remove']:
    Path(rel).unlink()
PY
