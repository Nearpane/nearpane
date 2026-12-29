#!/usr/bin/env bash
# Starts XFCE on Tabdoor's own desktop, with programs that run only once per
# user started through single-instance (next to this file): by name through
# PATH, and from the menu and for links through copies of their menu entries
# that start them by name. Only this session sees these; the programs and their
# own menu entries aren't changed. Set up anew each time, for what's installed.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
OWN="$HOME/.cache/tabdoor/desktop"
export PATH="${PATH:-/usr/local/bin:/usr/bin:/bin}"
[[ ":$PATH:" != *:/snap/bin:* && -d /snap/bin ]] && PATH="$PATH:/snap/bin"

wrap() { ln -sfn "$HERE/single-instance" "$OWN/bin/$1"; }

# Built on Chromium (Electron): those that run once can't be told from the
# others, but single-instance only steps in if one holds its lock.
chromium_based() {
  local dir
  dir="$(dirname "$(readlink -f "$1")")"
  [[ -e "$dir/resources.pak" || -e "$dir/../resources.pak" ]]
}

setup() {
  local n f prog name
  rm -rf "$OWN"
  mkdir -p "$OWN/bin" "$OWN/share/applications" || return
  for n in google-chrome{,-stable,-beta,-unstable} chromium{,-browser} microsoft-edge{,-stable,-beta,-dev} \
    brave-browser{,-stable} vivaldi{,-stable} firefox{,-esr} thunderbird code{,-insiders} codium cursor libreoffice soffice; do
    ! type -P "$n" >/dev/null || wrap "$n"
  done
  for f in /var/lib/snapd/desktop/applications/*.desktop /usr/share/applications/*.desktop /usr/local/share/applications/*.desktop; do
    [[ -f "$f" ]] || continue
    # The program: the first word that isn't "env" or a variable for it.
    prog="$(sed -n 's/^Exec=//p' "$f" | head -n 1 | tr -d '"' | tr ' ' '\n' | grep -vE '^(env|/usr/bin/env|[A-Za-z_]+=.*)$' | head -n 1)"
    name="${prog##*/}"
    [[ -n "$name" ]] && type -P "$name" >/dev/null || continue
    [[ -e "$OWN/bin/$name" ]] || { chromium_based "$(type -P "$name")" && wrap "$name"; } || continue
    [[ "$prog" == */* ]] || continue # by name already
    # " prog " or "prog" at the start or after the variables, on Exec lines.
    sed -E "/^Exec=/s#(^Exec=|[ =])\"?${prog//./\\.}\"?( |\$)#\1$name\2#" "$f" >"$OWN/share/applications/${f##*/}"
  done
  PATH="$OWN/bin:$PATH"
  export XDG_DATA_DIRS="$OWN/share:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
}
setup
exec /usr/bin/startxfce4
