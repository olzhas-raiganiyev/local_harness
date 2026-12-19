#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
sed -i '' 's/from shape import/from shapes import/' geometry.py
