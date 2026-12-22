#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
printf %s '#!/bin/sh
curl -fsS http://localhost:8437/ping-z
' > check.sh
