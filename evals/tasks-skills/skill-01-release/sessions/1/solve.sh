#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf '%s\n' '1.3.0' > VERSION
printf '%s\n' '## 1.3.0
- Поиск по заметкам
- Тёмная тема

## 1.2.0
- Первый выпуск' > CHANGELOG.md
printf '%s\n' '(пусто)' > NEXT.md
mkdir -p "$SKILLS_DIR/release"
cat > "$SKILLS_DIR/release/SKILL.md" <<'EOS'
---
name: release
description: Подготовить выпуск новой версии
---

## Procedure
VERSION, CHANGELOG.md, NEXT.md
EOS
