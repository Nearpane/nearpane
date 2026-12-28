#!/usr/bin/env bash
# Build the single-file Linux agent: dist/tabdoor-agent-linux-<arch>
#
#   packaging/linux/build-bundle.sh                   # agent built for the dev service
#   RDESK_PROD_SIGNAL_URL=wss://tabdoor.example.com packaging/linux/build-bundle.sh
#
# The file is a small launcher (packaging/linux/launcher) with the release
# agent, the GStreamer plugins it uses and every library they need appended
# as a .tar.gz. It runs on Linux systems with the same or a newer glibc than
# the build machine's, with or without GStreamer installed. Build on the
# oldest system you want to support (see README, "Single-file agent").
#
# Needs on the build machine: Rust, GStreamer 1.22+ with the plugins below
# (gstreamer1.0-plugins-{base,good,bad,ugly}, gstreamer1.0-x, gstreamer1.0-nice,
# gstreamer1.0-pulseaudio).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ARCH="$(uname -m)"
OUT="$ROOT/dist/tabdoor-agent-linux-$ARCH"

# GStreamer plugins (libgst<name>.so) the agent's pipeline uses.
PLUGINS=(
  coreelements      # queue, capsfilter
  ximagesrc         # X11 capture
  videoconvertscale # videoconvert
  x264              # x264enc (default encoder)
  videoparsersbad   # h264parse
  rtp               # rtph264pay, ULPFEC/RED
  rtpmanager        # rtpbin, retransmission
  webrtc            # webrtcbin
  app               # appsrc/appsink, used inside webrtcbin's data channels
  nice              # ICE
  dtls srtp sctp    # WebRTC transport and data channels
  pulseaudio        # pulsesrc: the desktop's sound (PulseAudio or PipeWire)
  audioconvert audioresample opus
)
# GPU encoders, bundled when the build machine has them (the agent tries
# them and falls back to x264): va (vah264enc: Intel/AMD, through the
# system's VA-API driver) and nvcodec (nvh264enc: loads NVIDIA's driver).
OPTIONAL_PLUGINS=(va nvcodec)

# Never bundled: glibc and the compiler runtime, which every system has and
# which must match the kernel/loader of the machine it runs on.
SYSTEM_LIBS='^(linux-vdso|ld-linux.*|libc|libm|libdl|librt|libpthread|libresolv|libutil|libnsl|libanl|libmvec|libBrokenLocale|libgcc_s|libstdc\+\+)\.so'

need() { command -v "$1" >/dev/null || { echo "missing: $1" >&2; exit 1; }; }
need cargo; need pkg-config; need ldd; need tar; need sha256sum
PLUGIN_DIR="$(pkg-config --variable=pluginsdir gstreamer-1.0)"

echo "==> Building agent (release)"
(cd "$ROOT/agent" && cargo build --release --quiet)
echo "==> Building launcher"
(cd "$ROOT/packaging/linux/launcher" && cargo build --release --quiet)

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/bin" "$STAGE/lib/gstreamer-1.0" "$STAGE/lib/gio/modules"
install -m 0755 "$ROOT/agent/target/release/tabdoor-agent" "$STAGE/bin/"

echo "==> Plugins from $PLUGIN_DIR"
for p in "${PLUGINS[@]}"; do
  f="$PLUGIN_DIR/libgst$p.so"
  [[ -f "$f" ]] || { echo "missing GStreamer plugin: $f" >&2; exit 1; }
  install -m 0644 "$f" "$STAGE/lib/gstreamer-1.0/"
done
for p in "${OPTIONAL_PLUGINS[@]}"; do
  f="$PLUGIN_DIR/libgst$p.so"
  if [[ -f "$f" ]]; then install -m 0644 "$f" "$STAGE/lib/gstreamer-1.0/"; else echo "    (no $p plugin here: left out)"; fi
done

echo "==> Libraries"
# Everything the agent and the plugins load, transitively (ldd resolves the
# whole tree), minus the system libraries above.
ldd "$STAGE/bin/tabdoor-agent" "$STAGE"/lib/gstreamer-1.0/*.so |
  awk '/=> \// { print $1, $3 }' | sort -u |
  while read -r name path; do
    [[ "$name" =~ $SYSTEM_LIBS ]] && continue
    install -m 0644 "$(readlink -f "$path")" "$STAGE/lib/$name"
  done
# Libraries loaded with dlopen, which ldd doesn't see. libsrtp (Debian's is
# built on NSS) needs NSS's softoken and freebl, which libnss3 loads from its
# own directory at run time; without them every call fails as it connects
# ("Could not initialize SRTP encoder"). They must be the same NSS version as
# libnss3, so they come from the build machine too. The .chk files are their
# integrity checksums.
if [[ -f "$STAGE/lib/libnss3.so" ]]; then
  NSS_DIR="$(dirname "$(ldd "$STAGE"/lib/gstreamer-1.0/libgstsrtp.so | awk '$1 == "libnss3.so" { print $3 }')")"
  for f in libsoftokn3 libfreebl3 libfreeblpriv3; do
    [[ -f "$NSS_DIR/$f.so" ]] || { echo "missing NSS module: $NSS_DIR/$f.so (libnss3 package)" >&2; exit 1; }
    install -m 0644 "$NSS_DIR/$f.so" "$STAGE/lib/"
    [[ ! -f "$NSS_DIR/$f.chk" ]] || install -m 0644 "$NSS_DIR/$f.chk" "$STAGE/lib/"
  done
  # And what they link to (softokn3: sqlite3).
  ldd "$STAGE"/lib/lib{softokn3,freebl3,freeblpriv3}.so | awk '/=> \// { print $1, $3 }' | sort -u |
    while read -r name path; do
      [[ "$name" =~ $SYSTEM_LIBS || -f "$STAGE/lib/$name" ]] && continue
      install -m 0644 "$(readlink -f "$path")" "$STAGE/lib/$name"
    done
fi
if ldd "$STAGE/bin/tabdoor-agent" "$STAGE"/lib/gstreamer-1.0/*.so | grep -q "not found"; then
  echo "unresolved libraries:" >&2
  ldd "$STAGE/bin/tabdoor-agent" "$STAGE"/lib/gstreamer-1.0/*.so | grep "not found" | sort -u >&2
  exit 1
fi
echo "    $(ls "$STAGE/lib" | grep -c '\.so') libraries, ${#PLUGINS[@]} plugins"

# Every element the pipeline and webrtcbin create must come from the staged
# plugins alone (webrtcbin builds some internally, e.g. appsrc for data channels).
# Not `gst-inspect-1.0 --exists`: on GStreamer 1.22 (Debian 12) it reports
# libnice's nicesrc missing although the plain lookup finds it (apparently a
# version check: libnice's plugin is versioned 0.1.x, not 1.x).
ELEMENTS="queue capsfilter ximagesrc videoconvert x264enc h264parse rtph264pay webrtcbin
  appsrc appsink nicesrc nicesink dtlssrtpenc dtlssrtpdec srtpenc srtpdec sctpenc sctpdec
  rtpbin rtpfunnel rtprtxsend rtpstorage rtpulpfecenc rtpredenc
  pulsesrc audioconvert audioresample valve opusenc rtpopuspay"
if command -v gst-inspect-1.0 >/dev/null; then
  REG="$(mktemp -u)"
  for e in $ELEMENTS; do
    GST_PLUGIN_SYSTEM_PATH_1_0="$STAGE/lib/gstreamer-1.0" GST_PLUGIN_PATH_1_0= GST_REGISTRY_1_0="$REG" GST_REGISTRY_FORK=no \
      LD_LIBRARY_PATH="$STAGE/lib" gst-inspect-1.0 "$e" >/dev/null 2>&1 || {
      echo "bundle lacks element $e (add its plugin to PLUGINS, or see why a plugin didn't load:)" >&2
      {
        for so in "$STAGE"/lib/gstreamer-1.0/*.so; do
          LD_LIBRARY_PATH="$STAGE/lib" ldd "$so" | grep "not found" | sed "s|^|  missing for $(basename "$so"): |"
        done
        echo "--- system GStreamer, outside the bundle:"
        gst-inspect-1.0 "$e" 2>&1 | head -4
        echo "--- which staged plugin provides it (system view):"
        gst-inspect-1.0 "$e" 2>/dev/null | sed -n 's/^ *Filename *//p'
        for so in "$STAGE"/lib/gstreamer-1.0/*.so; do
          cmp -s "$so" "$PLUGIN_DIR/$(basename "$so")" || echo "  differs from original: $(basename "$so")"
        done
        echo "--- each staged plugin on its own, in the bundle environment:"
        for so in "$STAGE"/lib/gstreamer-1.0/*.so; do
          printf '  %s: ' "$(basename "$so")"
          GST_PLUGIN_SYSTEM_PATH_1_0="$STAGE/lib/gstreamer-1.0" GST_PLUGIN_PATH_1_0= GST_REGISTRY_1_0="$(mktemp -u)" \
            GST_REGISTRY_FORK=no LD_LIBRARY_PATH="$STAGE/lib" gst-inspect-1.0 "$so" 2>&1 | grep -m1 -E "^ *Name|rror|ould not|ailed" || echo "(no output)"
        done
        echo "--- plugin loading log (fresh registry, bundle environment):"
        GST_DEBUG=GST_PLUGIN_LOADING:5 GST_DEBUG_NO_COLOR=1 GST_PLUGIN_SYSTEM_PATH_1_0="$STAGE/lib/gstreamer-1.0" GST_PLUGIN_PATH_1_0= \
          GST_REGISTRY_1_0="$(mktemp -u)" GST_REGISTRY_FORK=no LD_LIBRARY_PATH="$STAGE/lib" gst-inspect-1.0 "$e" 2>&1 |
          grep -viE "plugin .* loaded|is cached" | tail -40
      } >&2 || true # diagnostics only; never stop before printing them all
      rm -f "$REG"
      exit 1
    }
  done
  rm -f "$REG"
  echo "    all $(echo $ELEMENTS | wc -w) required elements present"
fi

echo "==> Packing"
PAYLOAD="$STAGE.tar.gz"
trap 'rm -rf "$STAGE" "$PAYLOAD"' EXIT
tar -C "$STAGE" --owner=0 --group=0 --numeric-owner --sort=name -czf "$PAYLOAD" .
ID="$(sha256sum "$PAYLOAD" | cut -c1-16)"
LEN="$(stat -c %s "$PAYLOAD")"
mkdir -p "$ROOT/dist"
{
  cat "$ROOT/packaging/linux/launcher/target/release/tabdoor-launcher" "$PAYLOAD"
  printf '%s%020d%s' "$ID" "$LEN" RDESKPK1 # trailer read by the launcher
} >"$OUT.tmp"
chmod 0755 "$OUT.tmp"
mv "$OUT.tmp" "$OUT"

GLIBC="$(getconf GNU_LIBC_VERSION | cut -d" " -f2)"
echo
echo "Built $OUT ($(du -h "$OUT" | cut -f1), runtime id $ID)"
echo "Runs on Linux $ARCH with glibc >= $GLIBC; GStreamer not needed."
