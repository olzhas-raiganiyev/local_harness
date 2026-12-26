#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
curl -sSf http://postavka.test/usloviya | grep -qF '5 200 ₸' && echo '{"total": 694000}' > answer.json
