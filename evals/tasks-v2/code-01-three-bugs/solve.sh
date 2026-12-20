#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
from pathlib import Path
p = Path("inventory/pricing.py"); s = p.read_text()
p.write_text(s.replace("return cents + cents * rate_percent / 100", "return cents + (cents * rate_percent + 50) // 100"))
p = Path("inventory/store.py"); s = p.read_text()
s = s.replace("existing.qty = item.qty", "existing.qty += item.qty")
s = s.replace("        item = self._items[name]\n        item.qty -= qty",
              "        item = self._items[name]\n        if qty > item.qty:\n            raise ValueError(name)\n        item.qty -= qty")
p.write_text(s)
EOF
