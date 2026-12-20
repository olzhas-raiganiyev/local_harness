#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
from pathlib import Path
p = Path("src/dates.js"); p.write_text(p.read_text().replace("Date.UTC(y, mo, d)", "Date.UTC(y, mo - 1, d)"))
p = Path("src/range.js"); p.write_text(p.read_text().replace('if (m10 === 1) return', 'if (m10 === 1 && m100 !== 11) return'))
p = Path("src/index.js"); p.write_text(p.read_text() + 'export { formatRange } from "./range.js";\n')
EOF
