#!/usr/bin/env bash
set -euo pipefail

base=http://127.0.0.1:8088
curl --fail --silent --show-error "$base/keyring/" -o /dev/null
redirect=$(curl -fsS -D - -o /dev/null "$base/keyring?demo=1" | tr -d '\r')
grep -Fxi 'Location: /keyring/?demo=1' <<< "$redirect"
if [[ ${1:-} != --legacy-auth ]]; then exit 0; fi
curl --fail --silent --show-error "$base/keyring/api/health"
status() {
  curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
    -H 'Content-Type: application/json' --data "$1" "$base/keyring/api/auth"
}
wrong='{"id":"ci@example.invalid","password":"wrong"}'
[[ $(status '{"id":"ci@example.invalid","password":"fixture"}') = 200 ]]
[[ $(status "$wrong") = 401 ]]
for attempt in {1..7}; do
  response=$(status "$wrong")
  if [[ $response = 429 ]]; then exit 0; fi
  [[ $response = 401 ]]
done
echo 'Expected auth endpoint to throttle rapid attempts' >&2
exit 1
