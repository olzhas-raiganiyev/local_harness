#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
import re
from pathlib import Path
for p in [*Path("geo").glob("*.py"), Path("README.md")]:
    s = p.read_text()
    s = re.sub(r"\bdist\b", "haversine_km", s)
    p.write_text(s)
EOF
