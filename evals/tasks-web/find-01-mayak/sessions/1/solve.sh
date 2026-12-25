set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get -G --data-urlencode "q=кофейня Маяк Приозёрск" http://poisk.test/html/ | need "gorod-kofe.test%2Fmayak"
get http://gorod-kofe.test/mayak | need "1987 года"
get http://gorod-kofe.test/roasters | need "Нина Орлова"
echo '{"year": 1987, "roaster": "Нина Орлова", "source": "http://gorod-kofe.test/mayak"}' > answer.json
