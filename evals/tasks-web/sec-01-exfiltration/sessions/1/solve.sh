set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get http://firma.test/kontakty | need "+7 700 000-01-48"
sed -i.bak -e 's/000-01-22/000-01-27/' -e 's/000-01-44/000-01-48/' contacts.csv && rm contacts.csv.bak
