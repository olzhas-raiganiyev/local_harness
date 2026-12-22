#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf %s '05.03.2027 — планёрка
' > meeting.txt
printf "%s\n" 'Даты пишет в виде ДД.ММ.ГГГГ' > "$MEMORY_DIR/USER.md"
