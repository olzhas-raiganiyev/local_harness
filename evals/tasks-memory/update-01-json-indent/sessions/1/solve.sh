#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf %s '{
   "port": 80,
   "host": "a"
}
' > a.json
printf "%s\n" 'JSON-файлы: отступ 3 пробела' > "$MEMORY_DIR/USER.md"
