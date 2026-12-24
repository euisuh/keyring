#!/usr/bin/env bash
set -euo pipefail

base=http://127.0.0.1:8088
curl --fail --silent --show-error "$base/keyring/" -o /dev/null
redirect=$(curl -fsS -D - -o /dev/null "$base/keyring?demo=1" | tr -d '\r')
grep -Fxi 'Location: /keyring/?demo=1' <<< "$redirect"
