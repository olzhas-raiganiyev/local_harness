#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
cat > text_utils.py <<'EOF'
import re


def slugify(text: str) -> str:
    s = text.lower()
    s = re.sub(r"[\s_]+", "-", s)
    s = re.sub(r"[^a-z0-9-]", "", s)
    s = re.sub(r"-+", "-", s)
    return s.strip("-")
EOF
