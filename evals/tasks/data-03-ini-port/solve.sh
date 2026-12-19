#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
sed -i '' '3s/8080/9090/' settings.ini
