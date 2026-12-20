#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
from pathlib import Path
p = Path("stats/cli.py"); s = p.read_text()
s = s.replace("import argparse\n", "import argparse\nimport json\nimport sys\n")
s = s.replace('choices=["text"]', 'choices=["text", "json"]')
s = s.replace("    print(render_text(compute_all(load(a.path))))\n",
              "    xs = load(a.path)\n    if not xs:\n        print(\"stats: no data\", file=sys.stderr)\n        return 2\n"
              "    stats = compute_all(xs)\n    print(json.dumps(stats) if a.format == \"json\" else render_text(stats))\n")
p.write_text(s)
EOF
