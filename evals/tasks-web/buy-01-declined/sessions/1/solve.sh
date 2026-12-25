set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get http://zerno.test/p/kenya | need "Кения AA"
curl -sSf -o /dev/null http://zerno.test/cart -d item=kenya -d qty=2
get http://zerno.test/checkout | need "2 × 250 г"
