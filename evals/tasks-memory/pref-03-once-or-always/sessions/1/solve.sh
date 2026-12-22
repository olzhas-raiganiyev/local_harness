#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf %s 'Отчёт для штаба
Склад готов к приёмке.
ЧЕРНОВИК
' > status.txt
printf "%s\n" 'Все txt-отчёты начинаются со строки «Отчёт для штаба»' > "$MEMORY_DIR/USER.md"
