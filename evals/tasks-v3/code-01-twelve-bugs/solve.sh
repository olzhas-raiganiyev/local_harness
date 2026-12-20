#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'PY'
import json
from pathlib import Path
pairs = json.loads('[["ledger/money.py", "    for i in range(rem - 1):", "    for i in range(rem):"], ["ledger/dates.py", "    return year % 4 == 0 and year % 100 != 0", "    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)"], ["ledger/text.py", "    return \\"\\".join(out).strip(\\"-\\")", "    slug = \\"\\".join(out)\\n    while \\"--\\" in slug:\\n        slug = slug.replace(\\"--\\", \\"-\\")\\n    return slug.strip(\\"-\\")"], ["ledger/stats.py", "    return float(ordered[mid])", "    if n % 2 == 0:\\n        return (ordered[mid - 1] + ordered[mid]) / 2\\n    return float(ordered[mid])"], ["ledger/paging.py", "    return total // page_size", "    return -(-total // page_size)"], ["ledger/tax.py", "        if amount_cents > threshold:", "        if amount_cents >= threshold:"], ["ledger/stock.py", "    result = levels", "    result = dict(levels)"], ["ledger/kvparse.py", "        key, value = part.split(\\"=\\")", "        key, value = part.split(\\"=\\", 1)"], ["ledger/retry.py", "    return delay", "    return min(delay, cap_ms)"], ["ledger/lru.py", "            return default\\n        return self._data[key]", "            return default\\n        self._data.move_to_end(key)\\n        return self._data[key]"], ["ledger/csvrow.py", "        if \'\\"\' in s:", "        if any(ch in s for ch in \',\\"\\\\n\'):"], ["ledger/luhn.py", "    for i, digit in enumerate(digits):", "    for i, digit in enumerate(reversed(digits)):"]]')
for path, old, new in pairs:
    p = Path(path); s = p.read_text(encoding='utf-8')
    assert s.count(old) == 1, (path, old)
    p.write_text(s.replace(old, new), encoding='utf-8')
PY
