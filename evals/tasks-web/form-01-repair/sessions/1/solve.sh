set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get http://remont.test/zayavka | need "Только необходимые"
post() { curl -sS http://remont.test/zayavka --data-urlencode "name=Тимур Абенов" --data-urlencode "phone=$1" \
  -d model=m2p -d date=2027-01-20 -d time=pm -d agree=yes --data-urlencode "problem=подтекает группа, давление упало до 6 бар"; }
post "8 700 000 01 42" | need "Телефон нужен в формате"
post "+7 700 000-01-42" | need "РМ-4821"
echo РМ-4821 > ticket.txt
