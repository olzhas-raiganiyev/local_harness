#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf '{"name": "orion", "port": 8080, "debug": false, "features": ["search", "export"]}\n' > config.json
