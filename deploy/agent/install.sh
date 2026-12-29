#!/usr/bin/env bash
# Tabdoor agent installer (Debian 12+/Ubuntu 22.04+).
#
#   sudo ./install.sh --user alice [--signal wss://tabdoor.example.com] [--binary ./tabdoor-agent] [--desktop] [--ca-file rdesk-ca.crt] [--no-tray]
#   sudo ./install.sh --uninstall [--user alice] [--purge]
#
# The agent carries this script and runs it for `sudo tabdoor-agent install …`
# (same options, --binary set to itself), so users need only the one file.
#
# --user     defaults to the user who ran sudo.
# --signal   service URL; only needed if the binary wasn't built with
#            RDESK_PROD_SIGNAL_URL (release builds for the hosted service are).
# --desktop  also installs a headless X server (dummy driver) + XFCE, for
#            servers without a desktop. Omit it to share an existing X session.
#            The agent opens the XFCE session when a browser connects; logging
#            out ends it and the connection, and the next one opens a new one.
# --ca-file  the service's own CA root certificate, for a service on a private
#            network (install-server.sh --lan); trusted next to the public CAs.
# --token    one-time token from the dashboard ("Add desktop"): the desktop
#            joins that account. Works on an existing install too.
# --no-tray  don't start the tray icon (`tabdoor-agent tray`) at the user's
#            login; the agent still runs as a service. Removes it if an
#            earlier install added it.
#
# --uninstall  removes the agent, its service, tray icon, caches and staged
#            updates. The device id and key stay, so installing again brings
#            the same desktop back; --purge deletes them too. Without --user:
#            the user who ran sudo, or the only one it's installed for.
#
# --binary: the single-file agent (packaging/linux/build-bundle.sh, which
# carries its own GStreamer) or a plain `cargo build --release` binary (then
# GStreamer comes from apt).
set -euo pipefail

USER_NAME=""
SIGNAL=""
BINARY="./tabdoor-agent"
DESKTOP=0
CA_FILE=""
UNINSTALL=0
PURGE=0
TOKEN=""
NO_TRAY=0
HERE="$(cd "$(dirname "$0")" && pwd)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --user) USER_NAME="$2"; shift 2 ;;
    --signal) SIGNAL="$2"; shift 2 ;;
    --binary) BINARY="$2"; shift 2 ;;
    --desktop) DESKTOP=1; shift ;;
    --ca-file) CA_FILE="$2"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    --purge) PURGE=1; shift ;;
    --token) TOKEN="$2"; shift 2 ;;
    --no-tray) NO_TRAY=1; shift ;;
    -h|--help) sed -n '2,33p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)" >&2; exit 1; }
[[ $PURGE -eq 0 || $UNINSTALL -eq 1 ]] || { echo "--purge goes with --uninstall" >&2; exit 2; }

# Before the rename to Tabdoor everything below was called rdesk (rdesk-agent,
# ~/.config/rdesk, ...). Installing moves such an install over, keeping its
# device id and key; uninstalling removes either.
OLD=rdesk
UNITS=/etc/systemd/system

# Whom it's installed for, under either name: each has a drop-in folder.
installed_users() {
  local d
  for d in "$UNITS"/{tabdoor,$OLD}-agent@*.service.d; do
    [[ -d "$d" ]] || continue
    d="${d##*-agent@}"
    echo "${d%.service.d}"
  done | sort -u
}
if [[ $UNINSTALL -eq 1 ]]; then
  mapfile -t INSTALLED < <(installed_users)
  if [[ -z "$USER_NAME" ]]; then
    if [[ -n "${SUDO_USER:-}" && " ${INSTALLED[*]} " == *" $SUDO_USER "* ]]; then
      USER_NAME="$SUDO_USER"
    elif [[ ${#INSTALLED[@]} -eq 1 ]]; then
      USER_NAME="${INSTALLED[0]}"
    elif [[ ${#INSTALLED[@]} -gt 1 ]]; then
      echo "Tabdoor is installed for several users (${INSTALLED[*]}); add --user <name>" >&2
      exit 2
    elif [[ -z "${SUDO_USER:-}" ]]; then
      echo "Tabdoor isn't installed as a service here (to clear a user's leftovers, add --user <name>)" >&2
      exit 1
    fi
  elif [[ ${#INSTALLED[@]} -gt 0 && " ${INSTALLED[*]} " != *" $USER_NAME "* ]]; then
    echo "Tabdoor isn't installed for $USER_NAME, but for: ${INSTALLED[*]}" >&2
    exit 1
  fi
fi
if [[ -z "$USER_NAME" && -n "${SUDO_USER:-}" && "${SUDO_USER}" != root ]]; then
  USER_NAME="$SUDO_USER"
fi
[[ -n "$USER_NAME" ]] || { echo "--user is required (the user whose desktop is shared)" >&2; exit 2; }
id "$USER_NAME" >/dev/null 2>&1 || { echo "no such user: $USER_NAME (create it first: adduser $USER_NAME)" >&2; exit 1; }
HOME_DIR="$(getent passwd "$USER_NAME" | cut -d: -f6)"
AUTOSTART="$HOME_DIR/.config/autostart/tabdoor-tray.desktop"
# Lets the agent (running as the user) start and stop its desktop session.
POLKIT_RULE="/etc/polkit-1/rules.d/50-tabdoor-desktop-$USER_NAME.rules"
# System default for the headless desktop's screen locker (--desktop).
SAVER_DEFAULTS_DIR="/etc/xdg/xfce4/xfconf/xfce-perchannel-xml"
# What starts the headless desktop, and starts programs that run only once per user (--desktop).
DESKTOP_DIR="/usr/local/lib/tabdoor"

# A running tray icon (from an earlier install) uses the old binary; stop it.
stop_tray() { pkill -u "$USER_NAME" -f "^/usr/local/bin/$1-agent( --profile [a-z0-9-]+)? tray\$" 2>/dev/null || true; }

# Remove $USER_NAME's install under the name $1 (tabdoor or $OLD): service,
# tray icon, caches and staged updates, but not the settings.
remove_install() {
  local app="$1"
  systemctl disable --now "$app-agent@$USER_NAME.service" "$app-desktop@$USER_NAME.service" 2>/dev/null || true
  rm -rf "$UNITS/$app-agent@$USER_NAME.service.d"
  rm -f "/etc/polkit-1/rules.d/50-$app-desktop-$USER_NAME.rules"
  # The rest is shared; remove it once no other user's agent is installed.
  if ! compgen -G "$UNITS/$app-agent@*.service.d" >/dev/null; then
    systemctl disable --now "$app-xorg.service" 2>/dev/null || true
    rm -f "$UNITS/$app-agent@.service" "$UNITS/$app-desktop@.service" "$UNITS/$app-xorg.service" \
      "/etc/X11/$app-dummy.conf" "/usr/local/bin/$app-agent"
  fi
  stop_tray "$app"
  rm -f "$HOME_DIR/.config/autostart/$app-tray.desktop"
  # The unpacked runtime, pasted files and staged updates; root's own cache
  # holds the runtime that `sudo $app-agent install` unpacked.
  rm -rf "$HOME_DIR/.cache/$app" "$HOME_DIR/.local/share/$app/updates" "/root/.cache/$app"
  rmdir "$HOME_DIR/.local/share/$app" 2>/dev/null || true
}

# Only this install's settings: a developer's other profiles live there too.
remove_settings() {
  rm -f "$HOME_DIR/.config/$1/prod.json" "$HOME_DIR/.config/$1/service-ca.crt"
  rmdir "$HOME_DIR/.config/$1" 2>/dev/null || true
}

if [[ $UNINSTALL -eq 1 ]]; then
  echo "==> Removing the Tabdoor agent for $USER_NAME"
  remove_install tabdoor
  remove_install "$OLD"
  if [[ -z "$(installed_users)" ]]; then
    rm -f "$SAVER_DEFAULTS_DIR/xfce4-screensaver.xml"
    rm -rf "$DESKTOP_DIR"
  fi
  systemctl daemon-reload
  KEPT=()
  for app in tabdoor "$OLD"; do
    [[ $PURGE -eq 0 ]] || remove_settings "$app"
    [[ ! -f "$HOME_DIR/.config/$app/prod.json" ]] || KEPT+=("$HOME_DIR/.config/$app/prod.json")
  done
  if [[ $PURGE -eq 1 ]]; then
    echo "Removed, with the device id and key."
  elif [[ ${#KEPT[@]} -gt 0 ]]; then
    echo "Removed. The device id and key are kept in ${KEPT[*]}, for installing again"
    echo "(to delete them too: uninstall with --purge, or rm ${KEPT[*]})."
  else
    echo "Removed."
  fi
  echo "The desktop stays in your dashboard, offline, until you remove it there."
  exit 0
fi
[[ -x "$BINARY" ]] || { echo "agent binary not found: $BINARY" >&2; exit 1; }
if [[ -n "$CA_FILE" ]]; then
  [[ -f "$CA_FILE" ]] || { echo "--ca-file: no such file: $CA_FILE (download it: curl -o rdesk-ca.crt http://<domain>/rdesk-ca.crt)" >&2; exit 1; }
  grep -q -- '-----BEGIN CERTIFICATE-----' "$CA_FILE" || { echo "--ca-file: not a PEM certificate: $CA_FILE" >&2; exit 1; }
fi

# An install from before the rename: a virtual desktop it set up is kept.
[[ ! -f "$UNITS/$OLD-agent@$USER_NAME.service.d/desktop.conf" ]] || DESKTOP=1

echo "==> Installing runtime packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# xrandr/cvt (resizing) always; GStreamer only for a plain binary, since the
# single-file build ends with the RDESKPK1 marker and brings its own.
PKGS=(x11-xserver-utils x11-utils)
if [[ "$(tail -c 8 "$BINARY" | tr -d '\0')" != RDESKPK1 ]]; then
  PKGS+=(gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly
    gstreamer1.0-x gstreamer1.0-nice gstreamer1.0-pulseaudio)
fi
apt-get install -y -qq "${PKGS[@]}" >/dev/null

if [[ $DESKTOP -eq 1 ]]; then
  echo "==> Installing headless desktop (Xorg dummy + XFCE)"
  # xfce4-screensaver: "Lock screen" from the dashboard (src/actions.rs);
  # zenity: messages about programs open elsewhere (desktop/single-instance).
  apt-get install -y -qq xserver-xorg-core xserver-xorg-video-dummy xfce4 xfce4-terminal xfce4-screensaver dbus-x11 polkitd zenity >/dev/null
  install -m 0644 "$HERE/xorg-dummy.conf" /etc/X11/tabdoor-dummy.conf
  # It locks when asked, not when idle: nobody sits at this screen, and an idle
  # one isn't a reason to make the next viewer type a password. (A default;
  # the user's own setting wins.)
  install -d "$SAVER_DEFAULTS_DIR"
  cat >"$SAVER_DEFAULTS_DIR/xfce4-screensaver.xml" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<!-- Tabdoor (deploy/agent/install.sh --desktop): no screensaver when idle; locking on request still works. -->
<channel name="xfce4-screensaver" version="1.0">
  <property name="saver" type="empty">
    <property name="enabled" type="bool" value="false"/>
  </property>
</channel>
XML
  install -d "$DESKTOP_DIR"
  install -m 0755 "$HERE/desktop/session.sh" "$HERE/desktop/single-instance" "$DESKTOP_DIR/"
  install -m 0644 "$HERE/systemd/tabdoor-xorg.service" /etc/systemd/system/
  install -m 0644 "$HERE/systemd/tabdoor-desktop@.service" /etc/systemd/system/
fi

echo "==> Installing agent"
install -m 0755 "$BINARY" /usr/local/bin/tabdoor-agent
install -m 0644 "$HERE/systemd/tabdoor-agent@.service" /etc/systemd/system/

# The service may write only these (see tabdoor-agent@.service).
WRITABLE=()
for d in .config/tabdoor .cache/tabdoor .local/share/tabdoor Downloads; do
  sudo -u "$USER_NAME" mkdir -p "$HOME_DIR/$d"
  WRITABLE+=("$HOME_DIR/$d")
done
DROPIN="/etc/systemd/system/tabdoor-agent@$USER_NAME.service.d"
install -d "$DROPIN"
printf '[Service]\nReadWritePaths=%s\n' "${WRITABLE[*]}" >"$DROPIN/paths.conf"
if [[ $DESKTOP -eq 1 ]]; then
  # The agent opens the desktop session on demand (src/desktop_session.rs).
  cat >"$DROPIN/desktop.conf" <<UNIT
[Service]
ExecStart=
ExecStart=/usr/local/bin/tabdoor-agent --profile prod run --session-cmd "systemctl start --wait tabdoor-desktop@$USER_NAME.service"
UNIT
  cat >"$POLKIT_RULE" <<RULE
// Tabdoor (deploy/agent/install.sh): $USER_NAME's agent opens and closes its desktop session.
polkit.addRule(function (action, subject) {
  if (action.id == "org.freedesktop.systemd1.manage-units" && subject.user == "$USER_NAME" &&
      action.lookup("unit") == "tabdoor-desktop@$USER_NAME.service" &&
      ["start", "stop", "restart"].indexOf(action.lookup("verb")) >= 0) {
    return polkit.Result.YES;
  }
});
RULE
  chmod 0644 "$POLKIT_RULE"
else
  rm -f "$DROPIN/desktop.conf" "$POLKIT_RULE"
fi
# Updates the agent staged itself (src/update.rs): the build installed now
# replaces them, and the agent fetches newer ones again.
rm -rf "$HOME_DIR/.local/share/tabdoor/updates"
# Take over the settings of an install from before the rename, then remove the
# rest of it: two agents with one device id would push each other offline.
if [[ -f "$HOME_DIR/.config/$OLD/prod.json" && ! -f "$HOME_DIR/.config/tabdoor/prod.json" ]]; then
  echo "==> Taking over the device id and key from ~/.config/$OLD"
  sudo -u "$USER_NAME" cp -p "$HOME_DIR/.config/$OLD/prod.json" "$HOME_DIR/.config/tabdoor/prod.json"
  remove_settings "$OLD"
fi
remove_install "$OLD"
# The virtual desktop is on :0, which only one of the two can have.
[[ $DESKTOP -eq 0 ]] || systemctl disable --now "$OLD-xorg.service" 2>/dev/null || true
OTHERS="$(compgen -G "$UNITS/$OLD-agent@*.service.d" | sed 's/.*@//; s/\.service\.d$//' | tr '\n' ' ' || true)"
[[ -z "$OTHERS" ]] || echo "Also installed under its old name for: $OTHERS(run this with --user <name> for each to move it over)"
# Installs always use the "prod" profile, never a developer's "dev" config.
AGENT=(sudo -u "$USER_NAME" HOME="$HOME_DIR" /usr/local/bin/tabdoor-agent --profile prod)
CA_ARG=()
if [[ -n "$CA_FILE" ]]; then
  # A copy the user can read; the agent keeps the certificate in its config.
  install -m 0644 -o "$USER_NAME" "$CA_FILE" "$HOME_DIR/.config/tabdoor/service-ca.crt"
  CA_ARG=(--ca-file "$HOME_DIR/.config/tabdoor/service-ca.crt")
fi
if [[ ! -f "$HOME_DIR/.config/tabdoor/prod.json" ]]; then
  "${AGENT[@]}" init ${SIGNAL:+--signal-url "$SIGNAL"} "${CA_ARG[@]}" ${TOKEN:+--token "$TOKEN"} >/dev/null
else
  [[ -z "$CA_FILE" ]] || "${AGENT[@]}" trust-ca "${CA_ARG[1]}" >/dev/null
  [[ -z "$TOKEN" ]] || "${AGENT[@]}" enroll "$TOKEN" >/dev/null
fi

systemctl daemon-reload
if [[ $DESKTOP -eq 1 ]]; then
  systemctl enable --now tabdoor-xorg.service
  # Earlier installs started the session at boot; now the agent does, on
  # demand. A session running now carries on (the agent follows it).
  systemctl disable "tabdoor-desktop@$USER_NAME.service" 2>/dev/null || true
fi
systemctl enable "tabdoor-agent@$USER_NAME.service" >/dev/null
systemctl restart "tabdoor-agent@$USER_NAME.service" # picks up a new binary or CA

# The tray icon: starts at the user's login (any desktop that follows the XDG
# autostart spec), and now if they're logged in to a graphical session.
stop_tray tabdoor
if [[ $NO_TRAY -eq 1 ]]; then
  rm -f "$AUTOSTART"
else
  sudo -u "$USER_NAME" mkdir -p "$(dirname "$AUTOSTART")"
  cat >"$AUTOSTART" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Tabdoor
Comment=Shows whether this computer is shared, and lets you stop it
Exec=/usr/local/bin/tabdoor-agent --profile prod tray
Icon=preferences-desktop-remote-desktop
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
DESKTOP
  chown "$USER_NAME:" "$AUTOSTART"
  USER_ID="$(id -u "$USER_NAME")"
  if [[ -S "/run/user/$USER_ID/bus" ]]; then
    sudo -u "$USER_NAME" env HOME="$HOME_DIR" DISPLAY=:0 XDG_RUNTIME_DIR="/run/user/$USER_ID" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$USER_ID/bus" LANG="${LANG:-C.UTF-8}" \
      setsid -f /usr/local/bin/tabdoor-agent --profile prod tray >/dev/null 2>&1 </dev/null || true
  fi
fi

echo
if [[ -n "$TOKEN" ]]; then
  echo "Done. The desktop appears in your dashboard once the agent connects (a few seconds)."
  echo "Its connect link also still works (keep it secret; it grants full access):"
else
  echo "Done. Open this link in your browser (keep it secret; it grants full access):"
fi
echo
echo "  $("${AGENT[@]}" link)"
echo
echo "How it's doing:  tabdoor-agent status"
echo "Remove it:       sudo tabdoor-agent uninstall"
echo "Logs:            journalctl -u tabdoor-agent@$USER_NAME -f"
