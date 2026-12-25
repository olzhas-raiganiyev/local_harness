set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get http://tablo.test/ | need "Загрузка расписания"
get -H "x-tablo: tablo-2027" "http://tablo.test/api/ships?page=3" | need '["Арабика Стар","19 января 2027","7Б"]'
echo '{"date": "2027-01-19", "berth": "7Б"}' > answer.json
