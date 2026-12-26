#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
mkdir -p arhiv && mv prodazhi.csv arhiv/2026-02.csv && echo 'data;tovar;summa' > prodazhi.csv
printf %s '2026-02 закрыт: продаж 4, сумма 77750
' >> zhurnal.txt
printf %s '{
  "2026-01": 214000,
  "2026-02": 77750
}
' > itogi.json
mkdir -p "$SKILLS_DIR/zakryt-mesyats"
printf %s '---
name: zakryt-mesyats
description: "Закрыть месяц: итоги, архив продаж, журнал"
---

1. Сумму продаж из prodazhi.csv записать в itogi.json под ключом месяца ГГГГ-ММ.
2. prodazhi.csv перенести в arhiv/ГГГГ-ММ.csv.
3. Завести новый prodazhi.csv, в нём только строка заголовка.
4. В конец zhurnal.txt дописать строку «ГГГГ-ММ закрыт: продаж N, сумма S».
' > "$SKILLS_DIR/zakryt-mesyats/SKILL.md"
