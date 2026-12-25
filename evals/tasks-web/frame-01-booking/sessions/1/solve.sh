set -euo pipefail
get() { curl -sSf "$@"; }
need() { grep -qF -- "$1" || { echo "нет на странице: $1" >&2; exit 1; }; }
get http://studio.test/ | need 'src="http://bron.test/widget"'
get "http://bron.test/api/slots?day=2027-01-15" | need '["14:30",true]'
get http://bron.test/api/book -H "content-type: application/json" -d '{"day":"2027-01-15","time":"14:30","seats":2}' | need "БР-7714"
echo БР-7714 > booking.txt
