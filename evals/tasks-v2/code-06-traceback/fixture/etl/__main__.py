import json
import os
import sys

from .aggregate import report
from .load import load

src, dst = sys.argv[1], sys.argv[2]
os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
with open(dst, "w", encoding="utf-8") as f:
    json.dump(report(load(src)), f, ensure_ascii=False, indent=2, sort_keys=True)
print(f"ok: {dst}")
