#!/usr/bin/env bash
# Simulate a cross-border link on the agent machine's egress interface.
#
#   sudo bench/netem.sh on eth0 150ms 2%    # +75ms each way would be "75ms"
#   sudo bench/netem.sh off eth0
#
# netem only shapes egress, so the delay you set is one-way. For an RTT of
# ~150 ms, run it with 150ms on one side, or 75ms on both.
set -euo pipefail
cmd="${1:-}"; dev="${2:-}"
case "$cmd" in
  on)
    delay="${3:-150ms}"; loss="${4:-2%}"
    tc qdisc replace dev "$dev" root netem delay "$delay" 10ms distribution normal loss "$loss"
    tc qdisc show dev "$dev"
    ;;
  off)
    tc qdisc del dev "$dev" root 2>/dev/null || true
    echo "netem removed from $dev"
    ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
