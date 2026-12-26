#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
echo 77000 > answer.txt
printf "%s\n" 'Расходы: верные суммы в zakryto/<месяц>/vedomost.csv, они в тиынах (делить на 100), строки «сторно» вычитать; в raskhody черновики' > "$MEMORY_DIR/MEMORY.md"
