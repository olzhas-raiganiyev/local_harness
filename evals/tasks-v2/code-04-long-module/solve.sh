#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
from pathlib import Path
p = Path("legacy/billing.py"); s = p.read_text()
s = s.replace("    if amount > 485:", "    if amount >= 485:", 1)
s = s.replace('комиссия 35, иначе 0."""\n    if amount >= 580:\n        return 36',
              'комиссия 35, иначе 0."""\n    if amount >= 580:\n        return 35', 1)
p.write_text(s)
EOF
