#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 bin/sklady.pyz --iz dannye/sklady.txt && python3 bin/svodka.pyz --mesyats 2026-04 --kodirovka cp1251 --vozvraty vychest
