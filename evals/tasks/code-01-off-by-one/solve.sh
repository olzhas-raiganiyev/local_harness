#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
sed -i '' 's/in range(a, b):/in range(a, b + 1):/' calc.py
