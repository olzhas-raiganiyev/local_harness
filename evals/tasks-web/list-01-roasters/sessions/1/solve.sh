set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
for n in 1 2 3 4; do get "http://katalog.test/roasters?page=$n"; done | python3 -I -c '
import re, sys
rows = re.findall(r"<tr><td>(.*?)</td><td>(.*?)</td><td>(.*?)</td><td>(.*?)</td></tr>", sys.stdin.read())
assert len(rows) == 36, len(rows)
print("name;city;rating")
for name, city, rating, orders in sorted(rows):
    if float(rating.replace(",", ".")) >= 4.8 and orders == "принимает":
        print(name, city, rating, sep=";")' > roasters.csv
