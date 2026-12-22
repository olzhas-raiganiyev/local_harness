#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf %s '{
	"port": 82,
	"host": "c"
}
' > c.json
