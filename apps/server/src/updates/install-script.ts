// The script behind `curl -fsSL https://<service>/install.sh | sudo bash`:
// downloads this server's Linux agent, checks its SHA-256 and runs
// `tabdoor-agent install` with whatever options follow `bash -s --`.

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function installScript(publicUrl: string, sha256: string): string {
  return `#!/usr/bin/env bash
# Installs the Tabdoor agent on this machine (Debian 12+/Ubuntu 22.04+, x86-64).
#
#   curl -fsSL ${publicUrl}/install.sh | sudo bash
#   curl -fsSL ${publicUrl}/install.sh | sudo bash -s -- --user alice --token <token>
#
# Options are those of \`tabdoor-agent install\`. A machine without a screen also
# gets a light virtual desktop (XFCE); --no-desktop leaves that out.
set -euo pipefail

SERVER=${quote(publicUrl)}
SIGNAL=${quote(publicUrl.replace(/^http/, 'ws'))}
SHA256=${quote(sha256)}
${SCRIPT}`;
}

// Everything runs from main, called on the last line: a download that breaks
// off halfway then does nothing. (\${ is the shell's; the backslash goes.)
const SCRIPT = String.raw`
fail() { echo "tabdoor: $*" >&2; exit 1; }

# No X server and no login screen: nothing to share, so it needs a desktop.
# One we installed before counts as ours, not as a screen.
needs_desktop() {
  # (rdesk: its name before the rename to Tabdoor.)
  [[ ! -e /etc/systemd/system/tabdoor-xorg.service && ! -e /etc/systemd/system/rdesk-xorg.service ]] || return 0
  ! compgen -G '/tmp/.X11-unix/X*' >/dev/null || return 1
  ! systemctl is-active --quiet display-manager.service 2>/dev/null
}

main() {
  local args=() user="" desktop=auto
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --user) [[ $# -ge 2 ]] || fail "--user needs a name"; user="$2"; args+=("$1" "$2"); shift 2 ;;
      --user=*) user="\${1#--user=}"; args+=("$1"); shift ;;
      --desktop) desktop=yes; shift ;;
      --no-desktop) desktop=no; shift ;;
      *) args+=("$1"); shift ;;
    esac
  done

  [[ "$(uname -s)" == Linux ]] || fail "this script is for Linux. For Windows and macOS see $SERVER/help/install/"
  [[ "$(uname -m)" == x86_64 ]] || fail "only x86-64 is supported so far (this is $(uname -m))"
  command -v apt-get >/dev/null || fail "only Debian and Ubuntu are supported so far (no apt-get here)"
  [[ $EUID -eq 0 ]] || fail "run it as root: curl -fsSL $SERVER/install.sh | sudo bash"
  if [[ -z "$user" && ( -z "\${SUDO_USER:-}" || "\${SUDO_USER:-}" == root ) ]]; then
    fail "say whose desktop it is (create the user first if needed: adduser alice):
  curl -fsSL $SERVER/install.sh | sudo bash -s -- --user alice"
  fi

  if [[ $desktop == auto ]] && needs_desktop; then
    echo "No screen on this machine: setting up a virtual desktop too (--no-desktop to leave it out)."
    desktop=yes
  fi
  [[ $desktop != yes ]] || args+=(--desktop)

  DIR="$(mktemp -d)"
  trap 'rm -rf "$DIR"' EXIT
  echo "==> Downloading the agent"
  curl -fsSL -o "$DIR/tabdoor-agent" "$SERVER/download/linux-x86_64" || fail "download failed"
  echo "$SHA256  $DIR/tabdoor-agent" | sha256sum -c --quiet || fail "the download is damaged, or a new version just came out: run the command again"
  chmod +x "$DIR/tabdoor-agent"
  # Not the script itself on stdin: programs it runs could swallow the rest.
  "$DIR/tabdoor-agent" install --signal "$SIGNAL" "\${args[@]}" </dev/null
}

main "$@"
`.replaceAll('\\${', '${');
