#!/usr/bin/env bash
# Build the macOS agent package: dist/rdesk-agent-macos-arm64.tar.gz
#
#   RDESK_PROD_SIGNAL_URL=wss://rdesk.example.com packaging/macos/build-package.sh
#
# The archive holds a folder with rdesk-agent and, in lib/, the GStreamer
# libraries it and its plugins need (found by walking `otool -L`) and the
# plugins in lib/gstreamer-1.0. Users need nothing else installed:
#
#   tar xzf rdesk-agent-macos-arm64.tar.gz
#   cd rdesk-agent-macos-arm64 && ./rdesk-agent install
#
# Needs on the build machine: Xcode's command line tools, Rust, and the
# official GStreamer.framework runtime and development packages
# (gstreamer.freedesktop.org; see .github/workflows/macos.yml). The build is
# signed ad hoc only: a copy downloaded with a browser needs
# `xattr -dr com.apple.quarantine rdesk-agent-macos-arm64` before it runs.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FW=/Library/Frameworks/GStreamer.framework/Versions/1.0
NAME=rdesk-agent-macos-arm64
OUT="$ROOT/dist/$NAME.tar.gz"
[[ -f "$FW/lib/libgstreamer-1.0.0.dylib" ]] || { echo "GStreamer.framework not found at $FW" >&2; exit 1; }

# GStreamer plugins (libgst<name>.dylib) the agent's pipeline uses.
PLUGINS=(
  coreelements      # queue, capsfilter
  app               # appsrc (ScreenCaptureKit frames and sound) and appsink
  videoconvertscale # videoconvert
  videorate         # caps the capture rate
  applemedia        # vtenc_h264_hw (the default encoder here)
  videotestsrc      # hwenc.rs tries the hardware encoder on a test picture
  x264 openh264     # software fallbacks
  videoparsersbad   # h264parse
  rtp rtpmanager    # RTP payloading, rtpbin, retransmission
  webrtc nice dtls srtp sctp
  audioconvert audioresample opus
)

echo "==> Building agent (release)"
export PKG_CONFIG_PATH="$FW/lib/pkgconfig"
export PATH="$FW/bin:$PATH"
# The framework's libraries are @rpath/libX.dylib, found in its lib/; the
# package keeps them in lib/ next to the agent. /usr/lib/swift: the Swift
# runtime ScreenCaptureKit's bridge needs (its build script's rpath doesn't
# reach the binary).
export RUSTFLAGS="${RUSTFLAGS:-} -C link-args=-Wl,-rpath,/usr/lib/swift -C link-args=-Wl,-rpath,@executable_path/lib -C link-args=-Wl,-rpath,$FW/lib"
(cd "$ROOT/agent" && cargo build --release --quiet)

STAGE="$(mktemp -d)/$NAME"
mkdir -p "$STAGE/lib/gstreamer-1.0"
cp "$ROOT/agent/target/release/rdesk-agent" "$STAGE/"
install_name_tool -delete_rpath "$FW/lib" "$STAGE/rdesk-agent"

echo "==> Plugins"
for p in "${PLUGINS[@]}"; do
  f="$FW/lib/gstreamer-1.0/libgst$p.dylib"
  [[ -f "$f" ]] || { echo "missing GStreamer plugin: $f" >&2; exit 1; }
  cp "$f" "$STAGE/lib/gstreamer-1.0/"
done

echo "==> Libraries"
# Copy every framework library the agent and the plugins load into lib/
# (@rpath/X is the framework's lib/X), and point absolute references at @rpath.
# (bash 3.2, macOS's own: no associative arrays, so `seen` is a list.)
queue=("$STAGE/rdesk-agent" "$STAGE"/lib/gstreamer-1.0/*.dylib)
seen=$'\n'
count=0
i=0
while ((i < ${#queue[@]})); do
  file="${queue[$i]}"; i=$((i + 1))
  own="$(otool -arch arm64 -D "$file" | tail -n +2)" # a library lists its own name first
  while read -r dep; do
    [[ "$dep" == "$own" ]] && continue
    case "$dep" in
      @rpath/libswift*) continue ;; # the Swift runtime: part of macOS (/usr/lib/swift)
      @rpath/*) rel="lib/${dep#@rpath/}" ;;
      "$FW"/lib/*) rel="${dep#"$FW"/}"; install_name_tool -change "$dep" "@rpath/${rel#lib/}" "$file" ;;
      *) continue ;;
    esac
    case "$seen" in *$'\n'"$rel"$'\n'*) continue ;; esac
    seen+="$rel"$'\n'
    count=$((count + 1))
    [[ -f "$FW/$rel" ]] || { echo "can't find $dep (from $file)" >&2; exit 1; }
    mkdir -p "$STAGE/$(dirname "$rel")"
    cp "$FW/$rel" "$STAGE/$rel"
    chmod u+w "$STAGE/$rel"
    queue+=("$STAGE/$rel")
  done < <(otool -arch arm64 -L "$file" | tail -n +2 | awk '{print $1}')
done
echo "    $count libraries, ${#PLUGINS[@]} plugins"

echo "==> Signing (ad hoc)"
find "$STAGE" -type f \( -name '*.dylib' -o -name rdesk-agent \) -exec codesign --force --sign - {} \;

# Check the elements load from the package alone: hide the framework meanwhile.
echo "==> Checking"
sudo mv /Library/Frameworks/GStreamer.framework /Library/Frameworks/GStreamer.framework.hidden
trap 'sudo mv /Library/Frameworks/GStreamer.framework.hidden /Library/Frameworks/GStreamer.framework' EXIT
"$STAGE/rdesk-agent" check

echo "==> Packing"
mkdir -p "$(dirname "$OUT")"
tar -C "$(dirname "$STAGE")" -czf "$OUT" "$NAME"
echo "Built $OUT ($(du -h "$OUT" | cut -f1))"
