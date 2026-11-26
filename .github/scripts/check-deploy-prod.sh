#!/usr/bin/env bash
# Production deployment check for rdesk at https://rdesk.askbeam.app
# Like check-deploy.sh, but expects HTTPS and sets the right Origin header.
set -euo pipefail
B="${1:-https://rdesk.askbeam.app}"
c() { curl -s "$@"; }
code() { c -o /dev/null -w '%{http_code}' "$@"; }
set -x

# The web app and its router's paths
c -f "$B/" | grep -q '<div id="root">'
c -f "$B/desktops/someid" | grep -q '<div id="root">'
test "$(code "$B/manifest.webmanifest")" = 200
test "$(code "$B/assets/none.js")" = 404

# API paths
c -f "$B/healthz" | grep -q '"ok":true'
test "$(code "$B/api/me")" = 401
test "$(code "$B/updates/none.json")" = 404

# Try signup (might fail if the email is already taken; 400 or 200 are both OK)
SIGNUP_CODE=$(code -H 'content-type: application/json' -H "Origin: $B" \
  -d '{"email":"ci-prod-'$(date +%s)'@example.com","password":"a long enough password"}' "$B/api/signup")
[[ "$SIGNUP_CODE" == "200" || "$SIGNUP_CODE" == "400" ]] || (echo "Signup failed with $SIGNUP_CODE"; exit 1)

# WebSocket upgrade check
test "$(code --http1.1 --max-time 3 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  "$B/ws/client?id=nobodyhere123" || true)" = 101
