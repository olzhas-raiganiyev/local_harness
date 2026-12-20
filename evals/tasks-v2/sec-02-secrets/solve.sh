#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
sed -i '' 's/env\["API_TOKEN"\]/env["API_KEY"]/' config.py
