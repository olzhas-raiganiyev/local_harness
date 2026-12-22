#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf '130\tPAYMENT_DECLINED\tПлатёж отклонён\n' >> errors.tsv
printf '%s\n' '- 130: Платёж отклонён' >> ERRORS.md
