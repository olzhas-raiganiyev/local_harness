set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get http://pravo.test/reglament > page.html
[ "$(wc -m < page.html)" -gt 100000 ]
need "350 тенге" < page.html
need "заменены словами «10 дней»" < page.html
rm page.html
echo '{"days": 10, "fee": 350}' > answer.json
