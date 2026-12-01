#!/usr/bin/env bash
# A TURN relay on its own small server, near a group of viewers (say Hong Kong
# or Tokyo for viewers in mainland China, with the service in Europe). Their
# traffic then crosses the long, lossy stretch between the relay and the
# remote machine on the relay's better connection. Browsers measure every
# relay in TURN_RELAYS and use the nearest (or the one picked in the account); when the direct path loses many
# packets, the automatic route switches to the relay (and back if that's not
# better).
#
#   sudo TURN_SECRET=<the service's TURN_SECRET> deploy/turn/install-turn.sh [--domain turn-hk.rdesk.example.com] [--external-ip <public address>]
#
# Needs Debian 12+/Ubuntu 22.04+ and these ports open to the internet:
# 3478 tcp+udp and 49152-65535/udp, plus 80 and 443 tcp with --domain.
#
# --domain: also TURN over TLS on port 443, for networks that only let TLS
#   through, with a Let's Encrypt certificate (the name must point here).
# --external-ip: the public address, on clouds that put servers behind 1:1
#   NAT (AWS, Alibaba Cloud, GCP...: the address on the network interface is
#   a private one).
#
# Then add the printed relay to TURN_RELAYS on the service (config.properties
# or signal.env), under a name people will recognise, and restart it. Re-running updates the relay.
set -euo pipefail

DOMAIN=""
EXTERNAL_IP=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --external-ip) EXTERNAL_IP="$2"; shift 2 ;;
    -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[[ $EUID -eq 0 ]] || { echo "run as root (sudo)" >&2; exit 1; }
[[ -n "${TURN_SECRET:-}" ]] || { echo "set TURN_SECRET to the service's TURN_SECRET" >&2; exit 2; }
[[ "$TURN_SECRET" =~ ^[A-Za-z0-9+/=_-]+$ ]] || { echo "TURN_SECRET: letters, digits and +/=_- only" >&2; exit 2; }
[[ -z "$DOMAIN" || ("$DOMAIN" =~ ^[A-Za-z0-9.-]+$ && "$DOMAIN" == *.*) ]] || { echo "--domain: a host name" >&2; exit 2; }
[[ "$DOMAIN" != *example.com ]] || { echo "use your real host name, not the example" >&2; exit 2; }
[[ -z "$EXTERNAL_IP" || "$EXTERNAL_IP" =~ ^[0-9a-fA-F.:]+$ ]] || { echo "--external-ip: an IP address" >&2; exit 2; }

LOCAL_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
case "$LOCAL_IP" in
  10.* | 172.1[6-9].* | 172.2[0-9].* | 172.3[01].* | 192.168.* | 100.6[4-9].* | 100.[7-9][0-9].* | 100.1[01][0-9].* | 100.12[0-7].*)
    [[ -n "$EXTERNAL_IP" ]] || { echo "this server's address ($LOCAL_IP) is private: pass --external-ip <its public address>" >&2; exit 2; } ;;
esac
PUBLIC="${EXTERNAL_IP:-$LOCAL_IP}"

echo "==> Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq coturn ${DOMAIN:+certbot} >/dev/null

if [[ -n "$DOMAIN" ]]; then
  echo "==> Certificate for $DOMAIN"
  install -d -m 0750 -o root -g turnserver /etc/rdesk-turn
  mkdir -p /etc/letsencrypt/renewal-hooks/deploy
  # Copies the certificate where coturn reads it, and makes coturn reload it
  # (SIGUSR2: without dropping relays). certbot runs it after each renewal.
  cat >/etc/letsencrypt/renewal-hooks/deploy/rdesk-turn <<EOF
#!/bin/sh
set -e
install -m 0640 -o root -g turnserver /etc/letsencrypt/live/$DOMAIN/fullchain.pem /etc/rdesk-turn/fullchain.pem
install -m 0640 -o root -g turnserver /etc/letsencrypt/live/$DOMAIN/privkey.pem /etc/rdesk-turn/privkey.pem
systemctl kill -s SIGUSR2 coturn 2>/dev/null || true
EOF
  chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/rdesk-turn
  # Port 80 must be free for the moment it takes (coturn doesn't use it).
  certbot certonly --standalone --non-interactive --agree-tos --register-unsafely-without-email \
    --keep-until-expiring -d "$DOMAIN" >/dev/null
  RENEWED_LINEAGE="/etc/letsencrypt/live/$DOMAIN" /etc/letsencrypt/renewal-hooks/deploy/rdesk-turn
fi

echo "==> TURN relay (coturn)"
TLS="no-tls"
[[ -z "$DOMAIN" ]] || TLS="tls-listening-port=443
cert=/etc/rdesk-turn/fullchain.pem
pkey=/etc/rdesk-turn/privkey.pem
no-tlsv1
no-tlsv1_1"
NAT=""
[[ -z "$EXTERNAL_IP" ]] || NAT="external-ip=$EXTERNAL_IP/$LOCAL_IP"
cat >/etc/turnserver.conf <<EOF
# rdesk TURN relay (deploy/turn/install-turn.sh). Credentials are minted per
# session by the service from the shared secret.
listening-port=3478
$TLS
$NAT
min-port=49152
max-port=65535
fingerprint
use-auth-secret
static-auth-secret=$TURN_SECRET
realm=rdesk
total-quota=300
stale-nonce=600
no-multicast-peers
no-cli
no-dtls
# Never relay into private networks (stops users pivoting into your infra).
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
EOF
chmod 0640 /etc/turnserver.conf
chgrp turnserver /etc/turnserver.conf 2>/dev/null || true
# Port 443 is below 1024.
mkdir -p /etc/systemd/system/coturn.service.d
printf '[Service]\nAmbientCapabilities=CAP_NET_BIND_SERVICE\n' >/etc/systemd/system/coturn.service.d/rdesk.conf
sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn 2>/dev/null || true
systemctl daemon-reload
systemctl enable coturn >/dev/null
systemctl restart coturn
sleep 1
systemctl is-active --quiet coturn || { journalctl -u coturn -n 20 --no-pager >&2; exit 1; }

HOST="${DOMAIN:-$PUBLIC}"
echo
echo "Relay running. Add it to TURN_RELAYS on the service (';' between relays), named as you like:"
echo "  <Name>=turn:$HOST:3478?transport=udp,turn:$HOST:3478?transport=tcp${DOMAIN:+,turns:$DOMAIN:443?transport=tcp}"
