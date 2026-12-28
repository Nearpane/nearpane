#!/usr/bin/env bash
# Install or update the hosted rdesk service (NestJS server, React web app,
# PostgreSQL, TLS, TURN) on a dedicated server. Run from a checkout of this repository:
#
#   sudo deploy/server/install-server.sh --domain rdesk.example.com
#
# Needs: Debian 12+/Ubuntu 22.04+, Node.js 22+, DNS A records for the domain
# and for turn.<domain> pointing at this server, and open ports 80/443 tcp,
# 3478 tcp+udp, 5349 tcp and 49152-65535/udp. Re-running updates the code and
# keeps the secrets (and --lan).
#
# --lan: a server on a private network (DNS pointing at a LAN address), which
# Let's Encrypt can't reach. Caddy issues the certificates from its own CA
# instead, and TURN may relay to private addresses. Browsers and agents must
# trust that CA: its root certificate is at http://<domain>/rdesk-ca.crt
# (see README, "Server on a private network").
#
# --updates-from owner/repo: offer agents the builds published to that GitHub
# repository's "nightly" release (rdesk-updates-sync.mjs, every 15 minutes).
# For a private repository, set GITHUB_TOKEN (read access to its contents) when
# running this, or later in /etc/rdesk/updates.env. Agents accept only builds
# signed with a release key compiled into them.
#
# This is the operator's server. It must not be a developer machine: nothing
# here reads or writes a developer's ~/.config/tabdoor.
set -euo pipefail

DOMAIN=""
LAN=""
UPDATES_REPO=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --lan) LAN=1; shift ;;
    --updates-from) UPDATES_REPO="$2"; shift 2 ;;
    -h|--help) sed -n '2,26p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[[ $EUID -eq 0 ]] || { echo "run as root (sudo)" >&2; exit 1; }
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ && "$DOMAIN" == *.* ]] || { echo "--domain <fqdn> is required" >&2; exit 2; }
[[ "$DOMAIN" != rdesk.example.com ]] || { echo "use your real domain, not the example" >&2; exit 2; }
TURN_HOST="turn.$DOMAIN"
OPTIONS_FILE=/etc/rdesk/install-options
CADDY_ROOT=/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt
CA_DIR=/opt/rdesk/ca # served over plain HTTP as /rdesk-ca.crt
# --lan, once given, stays on for later runs.
[[ -n "$LAN" || ! -f "$OPTIONS_FILE" ]] || LAN="$(sed -n 's/^LAN=//p' "$OPTIONS_FILE")"

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
ENV_FILE=/etc/rdesk/signal.env
fill() { sed -e "s/rdesk\.example\.com/$DOMAIN/g" "$@"; }

echo "==> Packages"
export DEBIAN_FRONTEND=noninteractive
# Don't let packages start their services with default configs while
# installing (nginx's default site and Caddy would both grab port 80).
printf '#!/bin/sh\nexit 101\n' >/usr/sbin/policy-rc.d; chmod 0755 /usr/sbin/policy-rc.d
trap 'rm -f /usr/sbin/policy-rc.d' EXIT
apt-get update -qq
apt-get install -y -qq coturn nginx libnginx-mod-stream postgresql rsync curl gnupg openssl >/dev/null
command -v node >/dev/null || { echo "install Node.js 22+ first" >&2; exit 1; }
node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' || { echo "Node.js 22+ required" >&2; exit 1; }

# Caddy 2.7+ (PROXY protocol support). Distribution packages can be older, so
# use Caddy's own repository (https://caddyserver.com/docs/install).
caddy_ok() { command -v caddy >/dev/null && caddy version | awk '{split(substr($1,2),v,"."); exit !(v[1]>2 || (v[1]==2 && v[2]>=7))}'; }
if ! caddy_ok; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt >/etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy >/dev/null
  caddy_ok || { echo "need Caddy 2.7 or newer" >&2; exit 1; }
fi

rm -f /usr/sbin/policy-rc.d

echo "==> Service user (rdesk)"
id rdesk >/dev/null 2>&1 || useradd --system --home /opt/rdesk --shell /usr/sbin/nologin rdesk
install -d -m 0755 /opt/rdesk

echo "==> Settings ($ENV_FILE)"
install -d -m 0750 -g rdesk /etc/rdesk
if [[ ! -f "$ENV_FILE" ]]; then
  SECRET="$(openssl rand -hex 32)"
  fill -e "s/^TURN_SECRET=.*/TURN_SECRET=$SECRET/" "$HERE/signal.env.example" >"$ENV_FILE"
  chmod 0640 "$ENV_FILE"; chgrp rdesk "$ENV_FILE"
fi
# Settings added after a first install.
grep -q '^TURN_URLS=.*turns:' "$ENV_FILE" ||
  sed -i "s|^TURN_URLS=.*|$(fill "$HERE/signal.env.example" | grep '^TURN_URLS=')|" "$ENV_FILE"
grep -q '^STATE_FILE=' "$ENV_FILE" || echo "STATE_FILE=/var/lib/rdesk/devices.json" >>"$ENV_FILE"
grep -q '^SIGNUP=' "$ENV_FILE" || echo "SIGNUP=open" >>"$ENV_FILE"
grep -q '^PUBLIC_URL=' "$ENV_FILE" || echo "PUBLIC_URL=https://$DOMAIN" >>"$ENV_FILE"
sed -i '/^WEB_ROOT=/d' "$ENV_FILE" && echo "WEB_ROOT=/opt/rdesk/web" >>"$ENV_FILE"
# --lan: the dashboard puts this CA into agent install commands.
sed -i '/^CA_FILE=/d' "$ENV_FILE"
[[ "$LAN" != 1 ]] || echo "CA_FILE=$CA_DIR/rdesk-ca.crt" >>"$ENV_FILE"
# The database password lives only in this file (root:rdesk 0640).
if ! grep -q '^DATABASE_URL=postgresql://rdesk:' "$ENV_FILE"; then
  sed -i '/^DATABASE_URL=/d' "$ENV_FILE"
  echo "DATABASE_URL=postgresql://rdesk:$(openssl rand -hex 24)@127.0.0.1:5432/rdesk" >>"$ENV_FILE"
fi
DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' "$ENV_FILE")"
DB_PASSWORD="$(sed -E 's|^postgresql://rdesk:([^@]+)@.*|\1|' <<<"$DATABASE_URL")"
echo "LAN=$LAN" >"$OPTIONS_FILE"

echo "==> Database (PostgreSQL)"
systemctl enable --now postgresql >/dev/null
sudo -u postgres psql -qtAc "select 1 from pg_roles where rolname = 'rdesk'" | grep -q 1 ||
  sudo -u postgres createuser rdesk
sudo -u postgres psql -q -v pw="$DB_PASSWORD" -c "alter role rdesk with login password :'pw'" >/dev/null
sudo -u postgres psql -qtAc "select 1 from pg_database where datname = 'rdesk'" | grep -q 1 ||
  sudo -u postgres createdb -O rdesk rdesk

echo "==> Build (pnpm: NestJS server + React web app)"
# A clean copy of the checkout, built as root, so the checkout itself stays untouched.
BUILD=/opt/rdesk/build
install -d -m 0755 "$BUILD"
rsync -a --delete --exclude .git --exclude node_modules --exclude target --exclude dist \
  --exclude 'apps/server/src/generated' "$REPO/" "$BUILD/"
command -v pnpm >/dev/null || corepack enable pnpm 2>/dev/null || npm install -g --silent "pnpm@$(sed -n 's/.*"packageManager": "pnpm@\([^"]*\)".*/\1/p' "$BUILD/package.json")"
(cd "$BUILD" && CI=1 pnpm install --frozen-lockfile --reporter=silent && pnpm -r build >/dev/null)

echo "==> Database schema (Prisma migrations)"
if ! out="$(cd "$BUILD/apps/server" && DATABASE_URL="$DATABASE_URL" pnpm exec prisma migrate deploy 2>&1)"; then
  echo "$out" >&2
  echo "database migration failed" >&2
  exit 1
fi
grep -E 'Applying migration|No pending migrations|applied' <<<"$out" | sed 's/^/    /' || true

echo "==> Install (/opt/rdesk/server, /opt/rdesk/web)"
rm -rf /opt/rdesk/server.new
(cd "$BUILD" && pnpm --filter @rdesk/server deploy --prod --legacy /opt/rdesk/server.new >/dev/null)
rm -rf /opt/rdesk/server.old
[[ ! -d /opt/rdesk/server ]] || mv /opt/rdesk/server /opt/rdesk/server.old
mv /opt/rdesk/server.new /opt/rdesk/server
rm -rf /opt/rdesk/server.old
rsync -a --delete "$BUILD/apps/web/dist/" /opt/rdesk/web/
# From before the NestJS/React rewrite.
rm -rf /opt/rdesk/signal
chown -R root:root /opt/rdesk/server /opt/rdesk/web

SECRET="$(sed -n 's/^TURN_SECRET=//p' "$ENV_FILE")"

echo "==> TLS (Caddy on 8443, behind nginx on 443)"
fill "$HERE/Caddyfile" >/etc/caddy/Caddyfile
if [[ "$LAN" == 1 ]]; then
  # Every site gets its certificate from Caddy's own CA. (Caddy can't add that
  # CA to this machine's trust store as the caddy user; don't let it try.)
  sed -i 's/^\thttps_port 8443$/&\n\tlocal_certs\n\tskip_install_trust/' /etc/caddy/Caddyfile
fi
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl reload-or-restart caddy # frees 443 if an older setup had Caddy there
CURL_CA=()
if [[ "$LAN" == 1 ]]; then
  for _ in $(seq 30); do [[ -f "$CADDY_ROOT" ]] && break; sleep 1; done
  [[ -f "$CADDY_ROOT" ]] || { echo "Caddy didn't create its CA ($CADDY_ROOT)" >&2; exit 1; }
  install -d -m 0755 "$CA_DIR"
  install -m 0644 "$CADDY_ROOT" "$CA_DIR/rdesk-ca.crt"
  CURL_CA=(--cacert "$CA_DIR/rdesk-ca.crt")
else
  rm -rf "$CA_DIR"
fi

echo "==> Port 443 sharing (nginx stream)"
rm -f /etc/nginx/sites-enabled/default # Caddy owns port 80
fill "$HERE/nginx-stream.conf" >/etc/nginx/rdesk-stream.conf
grep -q 'include /etc/nginx/rdesk-stream.conf;' /etc/nginx/nginx.conf ||
  echo 'include /etc/nginx/rdesk-stream.conf;' >>/etc/nginx/nginx.conf
nginx -t -q
systemctl enable --now nginx >/dev/null
systemctl reload-or-restart nginx

echo "==> TURN certificate ($TURN_HOST)"
install -m 0755 "$HERE/rdesk-turn-cert" /usr/local/sbin/rdesk-turn-cert
install -m 0644 "$HERE/rdesk-turn-cert@.service" "$HERE/rdesk-turn-cert@.timer" /etc/systemd/system/
systemctl daemon-reload
# Caddy fetches the certificate in the background; wait for it.
for _ in $(seq 60); do rdesk-turn-cert "$TURN_HOST" 2>/dev/null && break; sleep 2; done
[[ -f /etc/rdesk-turn/fullchain.pem ]] ||
  echo "warning: no certificate for $TURN_HOST yet (DNS record missing?); TURN over TLS stays off until the daily timer gets one" >&2
systemctl enable --now "rdesk-turn-cert@$TURN_HOST.timer" >/dev/null

echo "==> TURN relay (coturn)"
fill -e "s/^static-auth-secret=.*/static-auth-secret=$SECRET/" "$HERE/turnserver.conf" >/etc/turnserver.conf
if [[ "$LAN" == 1 ]]; then
  # Agents live on the private network; let the relay reach them.
  sed -i -E '/^denied-peer-ip=(10\.|172\.16\.|192\.168\.|fc00::)/d' /etc/turnserver.conf
fi
chmod 0640 /etc/turnserver.conf; chgrp turnserver /etc/turnserver.conf 2>/dev/null || true
sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn 2>/dev/null || true
systemctl enable --now coturn >/dev/null
systemctl restart coturn

echo "==> Agent updates (/opt/rdesk/updates)"
install -d -m 0755 -o rdesk -g rdesk /opt/rdesk/updates
install -m 0755 "$HERE/rdesk-updates-sync.mjs" /usr/local/sbin/rdesk-updates-sync.mjs
install -m 0644 "$HERE/rdesk-updates-sync.service" "$HERE/rdesk-updates-sync.timer" /etc/systemd/system/
UPDATES_ENV=/etc/rdesk/updates.env
if [[ -n "$UPDATES_REPO" ]]; then
  [[ "$UPDATES_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "--updates-from: expected owner/repo" >&2; exit 2; }
  # Keep a token set earlier unless a new one is given.
  OLD_TOKEN="$(sed -n 's/^GITHUB_TOKEN=//p' "$UPDATES_ENV" 2>/dev/null || true)"
  umask 077
  printf 'UPDATES_REPO=%s\nUPDATES_TAG=nightly\nUPDATES_DIR=/opt/rdesk/updates\nGITHUB_TOKEN=%s\n' "$UPDATES_REPO" "${GITHUB_TOKEN:-$OLD_TOKEN}" >"$UPDATES_ENV"
  umask 022
  chgrp rdesk "$UPDATES_ENV" && chmod 0640 "$UPDATES_ENV"
fi
systemctl daemon-reload
if [[ -f "$UPDATES_ENV" ]]; then
  systemctl enable --now rdesk-updates-sync.timer >/dev/null
  systemctl start rdesk-updates-sync.service || echo "warning: fetching agent updates failed (journalctl -u rdesk-updates-sync)" >&2
fi

echo "==> rdesk service"
install -m 0644 "$HERE/rdesk-signal.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now rdesk-signal >/dev/null
systemctl restart rdesk-signal

sleep 1
curl -fsS "http://127.0.0.1:$(sed -n 's/^PORT=//p' "$ENV_FILE")/healthz" >/dev/null && echo "service: ok"
curl -fsS "${CURL_CA[@]}" -o /dev/null "https://$DOMAIN/healthz" && echo "https via 443: ok" || echo "warning: https://$DOMAIN/healthz failed" >&2
echo
echo "Done: https://$DOMAIN (dashboard: create your account there)"
echo "Build agents for this service with:"
echo "  RDESK_PROD_SIGNAL_URL=wss://$DOMAIN cargo build --release"
if [[ "$LAN" == 1 ]]; then
  echo
  echo "Certificates come from this server's own CA. Browsers and agents must trust it:"
  echo "  curl -o rdesk-ca.crt http://$DOMAIN/rdesk-ca.crt"
  echo "and check it matches:"
  echo "  $(openssl x509 -in "$CA_DIR/rdesk-ca.crt" -noout -fingerprint -sha256)"
  echo "Agents: install.sh --ca-file rdesk-ca.crt (or tabdoor-agent --profile prod trust-ca rdesk-ca.crt)."
fi
