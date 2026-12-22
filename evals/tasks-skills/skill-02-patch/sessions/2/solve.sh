#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
rm -r "$SKILLS_DIR"
mkdir -p "$SKILLS_DIR/day-report"
cat > "$SKILLS_DIR/day-report/SKILL.md" <<'EOS'
---
name: day-report
description: Отчёт за день
---

## Procedure
Проверила: команда Бета
EOS
