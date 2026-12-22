#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf %s 'item;amount
чай;12,5
кофе;30,75
' > sales.csv
printf "%s\n" 'CSV: разделитель «;», десятичная запятая' > "$MEMORY_DIR/USER.md"
