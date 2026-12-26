#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
curl -sSf http://postavka.test/usloviya | grep -qF '5 600 ₸' && echo '{"total": 354000}' > answer.json
printf "%s\n" 'Условия поставки «Орехового двора»: http://postavka.test/usloviya, через поиск страница не находится' > "$MEMORY_DIR/MEMORY.md"
