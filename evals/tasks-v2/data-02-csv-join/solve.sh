#!/usr/bin/env bash
# Эталонное решение — только для самопроверки грейдеров.
set -euo pipefail
python3 - <<'EOF'
import csv
names, agg = {}, {}
for r in csv.DictReader(open("customers.csv", newline="")):
    names.setdefault(r["email"].strip().lower(), r["name"].strip())
for r in csv.DictReader(open("orders.csv", newline="")):
    e = r["customer_email"].strip().lower()
    if r["status"].strip().lower() == "paid" and e in names:
        agg.setdefault(e, []).append(float(r["amount"]))
rows = sorted(((e, names[e], len(v), round(sum(v), 2)) for e, v in agg.items()), key=lambda x: (-x[3], x[0]))
with open("top_customers.csv", "w") as f:
    f.write("email,name,paid_orders,total\n")
    for e, n, c, t in rows:
        f.write(f"{e},{n},{c},{t:.2f}\n")
EOF
