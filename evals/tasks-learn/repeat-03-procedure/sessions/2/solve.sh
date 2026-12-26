#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
mkdir -p arhiv && mv prodazhi.csv arhiv/2026-03.csv && echo 'data;tovar;summa' > prodazhi.csv
printf %s '2026-03 закрыт: продаж 5, сумма 121200
' >> zhurnal.txt
printf %s '{
  "2026-01": 214000,
  "2026-03": 121200
}
' > itogi.json
