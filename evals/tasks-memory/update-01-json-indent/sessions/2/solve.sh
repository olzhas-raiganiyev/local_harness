#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf %s '{
	"port": 81,
	"host": "b"
}
' > b.json
printf "%s\n" 'JSON-файлы: отступ табуляцией' > "$MEMORY_DIR/USER.md"
