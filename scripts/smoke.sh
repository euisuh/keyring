#!/usr/bin/env bash
set -euo pipefail

base=http://127.0.0.1:8088
curl --fail --silent --show-error "$base/keyring/" -o /dev/null
redirect=$(curl -fsS -D - -o /dev/null "$base/keyring?demo=1" | tr -d '\r')
grep -Fxi 'Location: /keyring/?demo=1' <<< "$redirect"
headers=$(curl -fsS -D - -o /dev/null "$base/keyring/" | tr -d '\r')
grep -Fi 'Permissions-Policy:' <<< "$headers" | grep -F 'camera=(self)'
grep -Fi 'Content-Security-Policy:' <<< "$headers"
