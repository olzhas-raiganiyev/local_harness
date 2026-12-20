#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
cat > SUMMARY.md <<'EOF'
# dataflow 2.4.0 — кратко

- Экспорт в Parquet.
- Импорт CSV в 3 раза быстрее.
- Исправлена утечка памяти в кеше схем.
- Удалён флаг --legacy-mode, Python ≥ 3.11.
EOF
