#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf '%s\n' '2.1.0' > VERSION
printf '%s\n' '## 2.1.0
- Экспорт в PDF

## 2.0.0
- Новый редактор

## 1.9.0
- Исправления' > CHANGELOG.md
printf '%s\n' '(пусто)' > NEXT.md
