set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get http://zerno.test/p/sidamo | need "3 200 ₸"
get http://zerno.test/delivery | need "900 ₸"
get http://lavka.test/kofe/sidamo | need "12 500 ₸"
get http://obzharka.test/p/17 | need "6 400 ₸"
printf 'shop;coffee;delivery;total\nzerno.test;12800;900;13700\nlavka.test;12500;1500;14000\nobzharka.test;12800;700;13500\n' > prices.csv
echo obzharka.test > best.txt
