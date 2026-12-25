set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get http://postavka.test/usloviya | need "5 200 ₸"
echo '{"goods": 624000, "delivery": 18000, "total": 642000}' > answer.json
