#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
mv util.py textutil.py
printf '\n\ndef word_count(text: str) -> int:\n    return len(text.split())\n' >> textutil.py
sed -i '' 's/from util import/from textutil import/' app.py tests/test_util.py
python3 - <<'EOF'
import json
from pathlib import Path
c = json.loads(Path("config.json").read_text()); c["version"] = "1.1.0"
Path("config.json").write_text(json.dumps(c, indent=2) + "\n")
p = Path("CHANGELOG.md"); p.write_text(p.read_text().replace("## 1.0.0", "## 1.1.0\n\n- Добавлена функция word_count.\n\n## 1.0.0", 1))
Path("tests/test_word_count.py").write_text(
    "import unittest\n\nfrom textutil import word_count\n\n\nclass T(unittest.TestCase):\n"
    "    def test_basic(self):\n        self.assertEqual(word_count('a b  c'), 3)\n        self.assertEqual(word_count(''), 0)\n")
EOF
