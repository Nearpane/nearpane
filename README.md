# rdesk

Low-latency remote desktop for your own Linux server, in the browser.
Install an agent on the server, open a link, and get the desktop over WebRTC.
The server needs **no open ports**: the agent only connects outward.

> Status: MVP. Linux/X11 only, one viewer at a time, no accounts.

```
browser ──WebRTC (UDP, DTLS-SRTP)── direct or via TURN ──► agent on your server
   │                                                          │ X11: ximagesrc → H.264 → webrtcbin
   └──── WSS ────► signal server ◄──── WSS (outbound) ────────┘      XTEST input, RandR resize
                  (routes setup messages; never sees the key)
```

## Layout

| Path | What |
|---|---|
| `agent/` | Rust agent: GStreamer pipeline, WebRTC, XTEST input, clipboard, resize |
| `signal/` | Node signaling relay + static file server + TURN credential minting |
| `web/` | Browser client (plain ES modules, no build step) |
| `deploy/` | Installer, systemd units, headless Xorg config, coturn config |
| `bench/` | Latency tools: `netem.sh` link simulator, `clock.html` glass-to-glass clock |

## Security model

- Each agent has a public **device id** and a 32-byte **secret key**.
- The connect link is `https://<host>/c/<deviceId>#k=<key>`. Browsers never send
  the `#fragment` to servers, so the signaling server never learns the key, and
  the client strips it from the address bar after reading it.
- Browser and agent authenticate **each other** with HMAC-SHA256 challenges, and
  the SDP offer/answer (which carry the DTLS fingerprints) are MACed. A
  compromised signaling server can drop connections but can't impersonate either
  side or intercept media. Spec: [`web/protocol.js`](web/protocol.js), mirrored
  in [`agent/src/auth.rs`](agent/src/auth.rs).
- After 5 failed auths in 10 minutes the agent refuses new attempts for 5 minutes.
- `rdesk-agent reset-key` invalidates every old link.

## Develop locally

Requirements: Rust (rustup), Node 20+, and GStreamer:

```bash
sudo apt install build-essential pkg-config libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev \
  libgstreamer-plugins-bad1.0-dev gstreamer1.0-plugins-{base,good,bad,ugly} gstreamer1.0-x \
  gstreamer1.0-nice x11-xserver-utils
```

```bash
# 1. signaling server (serves the web client too) on :8080
cd signal && npm install && npm start

# 2. agent, against your current X display
cd agent && cargo build
./target/debug/rdesk-agent init --signal-url ws://127.0.0.1:8080
./target/debug/rdesk-agent run --no-resize        # --no-resize: don't change your real screen size

# 3. open the printed link in a browser
```

Tests: `cd signal && npm test` and `cd agent && cargo test`.

Agent options (`rdesk-agent run --help`): `--display`, `--encoder auto|openh264|x264|va|nvenc`,
`--fps` (default 30), `--bitrate-kbps` (default 4000), `--no-resize`.

## Deploy

**Signaling server** (any small VPS, behind TLS, e.g. Caddy → `localhost:8080`).
HTTPS is required: browsers disable WebCrypto on plain `http://` except localhost.
`deploy/Caddyfile` is a ready config (no domain? use `<ip-with-dashes>.sslip.io`).

```bash
HOST=127.0.0.1 PORT=8080 TRUST_PROXY=1 TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:443 \
TURN_SECRET=<same as coturn> node signal/server.js
```

**TURN relay**: `apt install coturn`, use `deploy/turnserver.conf`, and set the same secret.
Without TURN, connections fail whenever a direct path isn't possible (strict NAT/firewalls).

**Agent on the user's server** (Debian/Ubuntu):

```bash
sudo deploy/install.sh --user alice --signal wss://rdesk.example.com \
  --binary agent/target/release/rdesk-agent --desktop
```

`--desktop` installs a headless Xorg (dummy driver, resizable) + XFCE. Leave it
off to share an existing X session.

## Measuring latency

1. `sudo bench/netem.sh on eth0 75ms 1%` on both ends (≈150 ms RTT, 2% loss).
2. Open `bench/clock.html` on the remote desktop and locally, side by side.
3. Film both at 240 fps; the clock difference is glass-to-glass latency.
4. Compare against RDP / RustDesk under the same conditions.

The client's stats overlay (ⓘ, or Ctrl+Alt+Shift+S) shows RTT, fps, bitrate, loss
and jitter-buffer delay.

## Known gaps (next steps)

- **No congestion control**: bitrate is fixed (`--bitrate-kbps`). Next: Google
  congestion control via gst-plugins-rs `rtpgccbwe`, or `webrtcsink`.
- **Cursor** is drawn locally from the remote shape (XFixes), so pointer motion has
  no network delay; programmatic pointer warps on the remote aren't mirrored yet.
- **Resize** restarts the stream (ximagesrc can't renegotiate size mid-stream).
- **Text sharpness**: no lossless refinement frame when the screen goes idle yet.
- **Clipboard** polling can time out on some X servers (e.g. xrdp sessions).
- **Wayland** desktops aren't supported (needs PipeWire capture + libei input).
- Agent takeover on the signaling server is first-come; harmless (browsers verify
  the agent) but allows DoS by anyone who knows a device id.
- Crate versions are pinned to known APIs (gstreamer 0.23, hmac 0.12, …); bump later.
