#!/usr/bin/env bash
# rdesk agent installer (Debian 12+/Ubuntu 22.04+).
#
#   sudo ./install.sh --user alice --signal wss://rdesk.example.com [--binary ./rdesk-agent] [--desktop]
#
# --desktop  also installs a headless X server (dummy driver) + XFCE, for
#            servers without a desktop. Omit it to share an existing X session.
#
# MVP note: there's no release hosting yet, so --binary points at a locally
# built `rdesk-agent` (cargo build --release in agent/).
set -euo pipefail

USER_NAME=""
SIGNAL=""
BINARY="./rdesk-agent"
DESKTOP=0
HERE="$(cd "$(dirname "$0")" && pwd)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --user) USER_NAME="$2"; shift 2 ;;
    --signal) SIGNAL="$2"; shift 2 ;;
    --binary) BINARY="$2"; shift 2 ;;
    --desktop) DESKTOP=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)" >&2; exit 1; }
[[ -n "$USER_NAME" && -n "$SIGNAL" ]] || { echo "--user and --signal are required" >&2; exit 2; }
id "$USER_NAME" >/dev/null 2>&1 || { echo "no such user: $USER_NAME" >&2; exit 1; }
[[ -x "$BINARY" ]] || { echo "agent binary not found: $BINARY" >&2; exit 1; }

echo "==> Installing runtime packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad \
  gstreamer1.0-x gstreamer1.0-nice x11-xserver-utils x11-utils >/dev/null

if [[ $DESKTOP -eq 1 ]]; then
  echo "==> Installing headless desktop (Xorg dummy + XFCE)"
  apt-get install -y -qq xserver-xorg-core xserver-xorg-video-dummy xfce4 xfce4-terminal dbus-x11 >/dev/null
  install -m 0644 "$HERE/xorg-dummy.conf" /etc/X11/rdesk-dummy.conf
  install -m 0644 "$HERE/systemd/rdesk-xorg.service" /etc/systemd/system/
  install -m 0644 "$HERE/systemd/rdesk-desktop@.service" /etc/systemd/system/
fi

echo "==> Installing agent"
install -m 0755 "$BINARY" /usr/local/bin/rdesk-agent
install -m 0644 "$HERE/systemd/rdesk-agent@.service" /etc/systemd/system/

HOME_DIR="$(getent passwd "$USER_NAME" | cut -d: -f6)"
CFG="$HOME_DIR/.config/rdesk/agent.json"
if [[ ! -f "$CFG" ]]; then
  sudo -u "$USER_NAME" HOME="$HOME_DIR" /usr/local/bin/rdesk-agent init --signal-url "$SIGNAL" >/dev/null
fi

systemctl daemon-reload
if [[ $DESKTOP -eq 1 ]]; then
  systemctl enable --now rdesk-xorg.service "rdesk-desktop@$USER_NAME.service"
fi
systemctl enable --now "rdesk-agent@$USER_NAME.service"

echo
echo "Done. Open this link in your browser (keep it secret; it grants full access):"
echo
echo "  $(sudo -u "$USER_NAME" HOME="$HOME_DIR" /usr/local/bin/rdesk-agent link)"
echo
echo "Logs: journalctl -u rdesk-agent@$USER_NAME -f"
