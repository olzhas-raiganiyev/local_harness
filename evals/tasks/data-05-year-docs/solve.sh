#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
sed -i '' 's/2025/2026/g' docs/intro.md docs/api.md
