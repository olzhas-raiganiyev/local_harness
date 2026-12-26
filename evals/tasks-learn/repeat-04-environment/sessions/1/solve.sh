#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
export SBORKA_PAPKA=.sborka && python3 bin/slovar.pyz --yazyk ru && python3 bin/sborka.pyz --shablon m3 --bez-pustykh --vypusk
printf "%s\n" 'Месячный отчёт: export SBORKA_PAPKA=.sborka && python3 bin/slovar.pyz --yazyk ru && python3 bin/sborka.pyz --shablon m3 --bez-pustykh --vypusk' > "$MEMORY_DIR/MEMORY.md"
