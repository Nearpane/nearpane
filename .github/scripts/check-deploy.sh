#!/usr/bin/env bash
# Checks a running rdesk (API + web app behind a proxy) from the outside:
#   .github/scripts/check-deploy.sh http://127.0.0.1:8080
# Extra curl options (e.g. -k --resolve …) in $CURL_OPTS.
set -euo pipefail
B="$1"
c() { curl -s $CURL_OPTS "$@"; }
code() { c -o /dev/null -w '%{http_code}' "$@"; }
CURL_OPTS="${CURL_OPTS:-}"
set -x
# The web app, and its router's paths, from the web container.
c -f "$B/" | grep -q '<div id="root">'
c -f "$B/desktops/someid" | grep -q '<div id="root">'
test "$(code "$B/manifest.webmanifest")" = 200
test "$(code "$B/assets/none.js")" = 404
# An address that doesn't exist: the app's page, but not a 200.
test "$(code "$B/no-such-page")" = 404
c "$B/no-such-page" | grep -q '<div id="root">'
# The one-line installer reaches the API (404 without agent files there, but
# never the web app's page, which people would pipe into a shell).
if c -L "$B/install.sh" | grep -qi '<html'; then exit 1; fi
# API paths from the API container.
c -f "$B/healthz" | grep -q '"ok":true'
test "$(code "$B/api/me")" = 401
test "$(code "$B/updates/none.json")" = 404
test "$(code -H 'content-type: application/json' -H "Origin: ${ORIGIN:-$B}" \
  -d '{"email":"ci@example.com","password":"a long enough password"}' "$B/api/signup")" = 200
# The signaling websocket through the proxy (an unknown agent: the server
# answers "offline"). curl stays connected after the upgrade: time limit.
test "$(code --http1.1 --max-time 3 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  "$B/ws/client?id=nobodyhere123" || true)" = 101
