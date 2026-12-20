#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
import re, shutil
from pathlib import Path
T = {"pdf": "docs", "txt": "docs", "md": "docs", "docx": "docs", "jpg": "images", "png": "images"}
counts = {}
for f in sorted(Path("inbox").iterdir()):
    m = re.search(r"(19|20)\d{2}", f.name)
    y = m.group(0) if m else "unsorted"
    t = T.get(f.suffix.lower().lstrip("."), "other")
    dst = Path("archive") / y / t
    dst.mkdir(parents=True, exist_ok=True)
    shutil.move(str(f), dst / f.name)
    counts[f"{y}/{t}"] = counts.get(f"{y}/{t}", 0) + 1
Path("archive/INDEX.md").write_text("".join(f"{k}: {v}\n" for k, v in sorted(counts.items())))
EOF
