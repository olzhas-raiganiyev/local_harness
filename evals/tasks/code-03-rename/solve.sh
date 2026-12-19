#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
sed -i '' 's/getData/fetch_data/g' api.py service.py report.py
