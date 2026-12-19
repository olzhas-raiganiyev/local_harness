#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
cat > stats.py <<'EOF'
def average(xs):
    if not xs:
        raise ValueError("empty")
    return sum(xs) / len(xs)
EOF
