#!/usr/bin/env bash
# Install or update the hosted rdesk service (signal server, web client, TLS,
# TURN) on a dedicated server. Run from a checkout of this repository:
#
#   sudo deploy/server/install-server.sh --domain rdesk.example.com
#
# Needs: Debian 12+/Ubuntu 22.04+, Node.js 20+, a DNS A record for the domain
# pointing at this server, and open ports 80/443 (TLS) and 3478 tcp+udp plus
# 49152-65535/udp (TURN). Re-running updates the code and keeps the secrets.
#
# This is the operator's server. It must not be a developer machine: nothing
# here reads or writes a developer's ~/.config/rdesk.
set -euo pipefail

DOMAIN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[[ $EUID -eq 0 ]] || { echo "run as root (sudo)" >&2; exit 1; }
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ && "$DOMAIN" == *.* ]] || { echo "--domain <fqdn> is required" >&2; exit 2; }
[[ "$DOMAIN" != rdesk.example.com ]] || { echo "use your real domain, not the example" >&2; exit 2; }

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
ENV_FILE=/etc/rdesk/signal.env

echo "==> Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq caddy coturn rsync >/dev/null
command -v node >/dev/null || { echo "install Node.js 20+ first" >&2; exit 1; }
node -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' || { echo "Node.js 20+ required" >&2; exit 1; }

echo "==> Service user and code (/opt/rdesk)"
id rdesk >/dev/null 2>&1 || useradd --system --home /opt/rdesk --shell /usr/sbin/nologin rdesk
install -d -m 0755 /opt/rdesk
rsync -a --delete --exclude node_modules --exclude test "$REPO/signal/" /opt/rdesk/signal/
rsync -a --delete "$REPO/web/" /opt/rdesk/web/
(cd /opt/rdesk/signal && npm ci --omit=dev --silent)
chown -R root:root /opt/rdesk

echo "==> Settings ($ENV_FILE)"
install -d -m 0750 -g rdesk /etc/rdesk
if [[ ! -f "$ENV_FILE" ]]; then
  SECRET="$(openssl rand -hex 32)"
  sed -e "s/rdesk.example.com/$DOMAIN/g" -e "s/^TURN_SECRET=.*/TURN_SECRET=$SECRET/" \
    "$HERE/signal.env.example" >"$ENV_FILE"
  echo "WEB_ROOT=/opt/rdesk/web" >>"$ENV_FILE"
  chmod 0640 "$ENV_FILE"; chgrp rdesk "$ENV_FILE"
fi
SECRET="$(sed -n 's/^TURN_SECRET=//p' "$ENV_FILE")"

echo "==> TLS proxy (Caddy)"
sed "s/rdesk.example.com/$DOMAIN/g" "$HERE/Caddyfile" >/etc/caddy/Caddyfile
systemctl reload-or-restart caddy

echo "==> TURN relay (coturn)"
sed -e "s/rdesk.example.com/$DOMAIN/g" -e "s/^static-auth-secret=.*/static-auth-secret=$SECRET/" \
  "$HERE/turnserver.conf" >/etc/turnserver.conf
chmod 0640 /etc/turnserver.conf; chgrp turnserver /etc/turnserver.conf 2>/dev/null || true
sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn 2>/dev/null || true
systemctl enable --now coturn >/dev/null
systemctl restart coturn

echo "==> Signal server"
install -m 0644 "$HERE/rdesk-signal.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now rdesk-signal >/dev/null
systemctl restart rdesk-signal

sleep 1
curl -fsS "http://127.0.0.1:$(sed -n 's/^PORT=//p' "$ENV_FILE")/healthz" >/dev/null && echo "signal: ok"
echo
echo "Done: https://$DOMAIN"
echo "Build agents for this service with:"
echo "  RDESK_PROD_SIGNAL_URL=wss://$DOMAIN cargo build --release"
