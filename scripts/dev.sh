#!/usr/bin/env bash
# Run the whole rdesk stack locally for development:
#   signal server on 127.0.0.1:$PORT, a virtual desktop (Xvfb + XFCE) on
#   :$DISPLAY_NUM, and a debug agent using the "dev" profile.
#
#   scripts/dev.sh            # Ctrl+C stops everything it started
#   PORT=8090 DISPLAY_NUM=21 PROFILE=dev2 scripts/dev.sh   # a second, independent stack
#
# Everything binds to localhost and uses ~/.config/rdesk/dev.json, so it never
# touches a production config or service. Already-running pieces (a signal
# server on $PORT, an X server on :$DISPLAY_NUM) are reused, not restarted.
set -euo pipefail

PORT="${PORT:-8080}"
DISPLAY_NUM="${DISPLAY_NUM:-20}"
SIZE="${SIZE:-1600x900}"
PROFILE="${PROFILE:-dev}"
# RESIZE=1 lets the browser resize the X screen. Only useful with an X server
# that supports RandR mode changes (e.g. Xorg + dummy driver, see README);
# the Xvfb this script starts can't change size.
RESIZE="${RESIZE:-0}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENT="$ROOT/agent/target/debug/rdesk-agent"
DPY=":$DISPLAY_NUM"

pids=()
cleanup() {
  trap - EXIT INT TERM
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM
up() { curl -fsS -m 1 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; }

echo "==> Building agent"
(cd "$ROOT/agent" && cargo build -q)
[[ -d "$ROOT/signal/node_modules" ]] || (cd "$ROOT/signal" && npm install --silent)

if up; then
  echo "==> Signal server already running on :$PORT (reusing)"
else
  echo "==> Signal server on 127.0.0.1:$PORT"
  [[ -n "${DATABASE_URL:-}" ]] || { echo "set DATABASE_URL to a PostgreSQL database for development (README, Develop locally)" >&2; exit 1; }
  (cd "$ROOT/signal" && HOST=127.0.0.1 PORT="$PORT" DATABASE_URL="$DATABASE_URL" exec node server.js) &
  pids+=($!)
  for _ in $(seq 50); do up && break; sleep 0.1; done
  up || { echo "signal server did not start" >&2; exit 1; }
fi

if [[ -S "/tmp/.X11-unix/X$DISPLAY_NUM" ]]; then
  echo "==> X server already running on $DPY (reusing)"
else
  echo "==> Virtual desktop on $DPY ($SIZE)"
  Xvfb "$DPY" -screen 0 "${SIZE}x24" -nolisten tcp >/dev/null 2>&1 &
  pids+=($!)
  for _ in $(seq 50); do [[ -S "/tmp/.X11-unix/X$DISPLAY_NUM" ]] && break; sleep 0.1; done
  # Start XFCE detached from whatever desktop session this terminal belongs to.
  env -u SESSION_MANAGER -u DBUS_SESSION_BUS_ADDRESS -u XDG_SESSION_ID -u XDG_CURRENT_DESKTOP \
    DISPLAY="$DPY" dbus-run-session startxfce4 >/dev/null 2>&1 &
  pids+=($!)
fi

export RDESK_PROFILE="$PROFILE"
if ! "$AGENT" link >/dev/null 2>&1; then
  "$AGENT" init --signal-url "ws://127.0.0.1:$PORT" --web-url "http://127.0.0.1:$PORT" >/dev/null
fi

echo
echo "Open ($PROFILE profile; keep it to yourself):"
echo
echo "  $("$AGENT" link)"
echo
echo "Ctrl+C to stop."
resize_flag=(--no-resize); [[ "$RESIZE" == 1 ]] && resize_flag=()
"$AGENT" run --display "$DPY" "${resize_flag[@]}" &
pids+=($!)
wait "${pids[-1]}"
