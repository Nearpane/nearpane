#!/usr/bin/env bash
# Simulate a cross-border link on the agent machine's egress interface.
#
#   sudo bench/netem.sh on eth0 150ms 2%            # delay + loss
#   sudo bench/netem.sh on eth0 150ms 2% 1500kbit   # ... and a bandwidth cap
#   sudo bench/netem.sh off eth0
#
# netem only shapes egress, so the delay you set is one-way. For an RTT of
# ~150 ms, run it with 150ms on one side, or 75ms on both. On `lo` every packet
# is shaped once per direction, so 50ms there means ~100 ms RTT.
set -euo pipefail
cmd="${1:-}"; dev="${2:-}"
case "$cmd" in
  on)
    delay="${3:-150ms}"; loss="${4:-2%}"; rate="${5:-}"; limit=1000
    if [[ -n "$rate" ]]; then
      # Buffer ~200 ms of traffic at the capped rate (1200-byte packets), like
      # a typical router. A huge buffer would add seconds of queueing delay.
      case "$rate" in
        *mbit) bps=$(( ${rate%mbit} * 1000000 )) ;;
        *kbit) bps=$(( ${rate%kbit} * 1000 )) ;;
        *) echo "rate must end in kbit or mbit" >&2; exit 2 ;;
      esac
      limit=$(( bps / 5 / 8 / 1200 )); (( limit < 10 )) && limit=10
    fi
    tc qdisc replace dev "$dev" root netem delay "$delay" 10ms distribution normal loss "$loss" \
      ${rate:+rate "$rate"} limit "$limit"
    tc qdisc show dev "$dev"
    ;;
  off)
    tc qdisc del dev "$dev" root 2>/dev/null || true
    echo "netem removed from $dev"
    ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
