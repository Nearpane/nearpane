// rdesk web client: signaling, end-to-end auth, WebRTC receive, reconnects.

import { importDeviceKey, mac, parseConnectLocation, randomNonce, verifyMac } from './protocol.js';
import { attachInput } from './input.js';
import { createRemoteCursor } from './cursor.js';
import { makeDraggable } from './toolbar.js';
import { attachFiles, createTransferUi, plainFiles } from './files.js';

const $ = (id) => document.getElementById(id);
const video = $('screen');
const remoteCursor = createRemoteCursor(video, $('rcursor'));
const overlay = $('overlay');
const statsEl = $('stats');
const transferUi = createTransferUi(document.body);
makeDraggable($('toolbar'), $('toolbar-grip'));

function setStatus(text, detail = '', error = false, idle = false) {
  overlay.hidden = false;
  overlay.classList.toggle('error', error);
  overlay.classList.toggle('idle', idle);
  $('btn-resume').hidden = !idle;
  $('status').textContent = text;
  $('detail').textContent = detail;
}

// The key is stripped from the address bar after first load, so remember it for
// this tab only (sessionStorage dies with the tab) to let a refresh reconnect.
function resolveLink() {
  const fresh = parseConnectLocation(location);
  const id = location.pathname.match(/^\/c\/([A-Za-z0-9_-]{8,64})\/?$/)?.[1];
  const slot = id && `rdesk.key.${id}`;
  try {
    if (fresh) sessionStorage.setItem(`rdesk.key.${fresh.deviceId}`, fresh.key);
    else if (slot && sessionStorage.getItem(slot)) return { deviceId: id, key: sessionStorage.getItem(slot) };
  } catch {}
  // No key: a desktop opened from the dashboard; the server hands out a pass.
  return fresh ?? (id ? { deviceId: id, key: null } : null);
}

if (!window.isSecureContext || !crypto.subtle) {
  setStatus(
    'HTTPS required',
    `Browsers disable the crypto this page needs on plain http:// (except localhost). ` +
      `Serve rdesk over HTTPS, or tunnel it: ssh -L 8080:127.0.0.1:8080 <server> and open http://127.0.0.1:8080/c/…`,
    true,
  );
  throw new Error('insecure context');
}

const link = resolveLink();
if (!link) {
  setStatus('Invalid link', 'Open the full link printed by `rdesk-agent link`, including the part after #.', true);
  throw new Error('invalid link');
}
// Keep the key out of history/screenshots of the address bar once read.
history.replaceState(null, '', `/c/${link.deviceId}${location.search}`);
// No key in the link: the session uses the server's pass (null here).
const keyPromise = link.key ? importDeviceKey(link.key).catch(() => false) : Promise.resolve(null);

let attempt = 0;
let session = null;
let resizedThisSession = false;

async function connect() {
  const key = await keyPromise;
  if (key === false) return setStatus('Invalid link', 'The key in this link is malformed.', true);

  session?.close();
  const s = (session = new Session(key));
  try {
    await s.run();
  } catch (e) {
    console.warn('session ended:', e);
  }
  if (session !== s) return; // superseded
  if (s.fatal === 'no access') {
    // No key in the link and no pass from the server: log in, or this account
    // can't open this desktop.
    const me = await fetch('/api/me').catch(() => null);
    if (me?.status === 401) {
      location.href = `/login?next=${encodeURIComponent(`/c/${link.deviceId}`)}`;
      return;
    }
    return setStatus(
      'No access',
      "Your account can't open this desktop from the dashboard (it isn't in your account, or it's set to link only). Use its full connect link.",
      true,
    );
  }
  if (s.fatal) {
    // Don't keep retrying a remembered key the agent has rejected.
    try {
      sessionStorage.removeItem(`rdesk.key.${link.deviceId}`);
    } catch {}
    return setStatus(s.fatal, '', true);
  }
  if (s.reason === 'another browser connected') {
    // Don't reconnect on our own: two open tabs would keep kicking each other off.
    $('toolbar').hidden = true;
    return setStatus('Opened somewhere else', 'This desktop is now being viewed in another tab or on another device.', false, true);
  }
  const delay = s.reason === 'resize' ? 200 : Math.min(30_000, 1000 * 2 ** Math.min(attempt++, 5));
  setStatus(s.reason === 'resize' ? 'Resizing…' : 'Reconnecting…', s.reason && s.reason !== 'resize' ? s.reason : '');
  setTimeout(connect, delay);
}

class Session {
  constructor(key) {
    this.key = key;
    this.reason = '';
    this.fatal = '';
    this.closed = false;
  }

  close() {
    this.closed = true;
    this.detachInput?.();
    clearInterval(this.statsTimer);
    this.pc?.close();
    this.ws?.close();
  }

  run() {
    return new Promise((resolve) => {
      this.done = (reason) => {
        if (this.closed) return;
        this.reason ||= reason;
        this.close();
        resolve();
      };
      setStatus('Connecting…');
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      this.ws = new WebSocket(`${proto}://${location.host}/ws/client?id=${encodeURIComponent(link.deviceId)}`);
      this.ws.onmessage = (ev) => this.onSignal(JSON.parse(ev.data)).catch((e) => this.done(String(e)));
      this.ws.onclose = () => this.done('connection to server closed');
      this.ws.onerror = () => this.done('cannot reach server');
    });
  }

  send(msg) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  async onSignal(msg) {
    switch (msg.type) {
      case 'config': {
        this.sid = msg.sid;
        this.iceServers = msg.iceServers;
        this.cnonce = randomNonce();
        let pass;
        if (!this.key) {
          // Opened from the dashboard: the server vouches for us with a pass,
          // and the handshake uses the session key it came with.
          if (!msg.pass || !msg.sessionKey) {
            this.fatal = 'no access';
            return this.done('no access');
          }
          this.key = await importDeviceKey(msg.sessionKey);
          pass = msg.pass;
        }
        setStatus('Authenticating…');
        this.send({ type: 'hello', cnonce: this.cnonce, ...(pass ? { pass } : {}) });
        break;
      }
      case 'challenge': {
        // The agent must prove it holds the key before we reveal anything.
        if (!(await verifyMac(this.key, 'agent', this.sid, this.cnonce, msg.proof))) {
          this.fatal = "Key mismatch: this link's key doesn't match the agent. It's probably an old link (run `rdesk-agent link` for the current one).";
          return this.done('agent auth failed');
        }
        this.send({ type: 'auth', mac: await mac(this.key, 'client', this.sid, msg.nonce) });
        setStatus('Starting stream…');
        break;
      }
      case 'offer': {
        if (!(await verifyMac(this.key, 'offer', this.sid, msg.sdp, msg.mac))) {
          this.fatal = 'Connection tampered with (offer failed integrity check).';
          return this.done('bad offer mac');
        }
        await this.answer(msg.sdp);
        break;
      }
      case 'ice':
        if (this.pc && msg.candidate) {
          await this.pc.addIceCandidate({ candidate: msg.candidate, sdpMLineIndex: msg.sdpMLineIndex }).catch(() => {});
        }
        break;
      case 'bye':
        if (msg.reason === 'this desktop accepts only its connect link' || msg.reason === 'connect pass rejected') {
          this.fatal = `${msg.reason[0].toUpperCase()}${msg.reason.slice(1)}. Open it with its full connect link (\`rdesk-agent link\` on that machine).`;
        }
        if (msg.reason === 'authentication failed') this.fatal = 'Wrong key. Get a fresh link with `rdesk-agent link`.';
        if (msg.reason?.startsWith('too many')) this.fatal = msg.reason;
        return this.done(msg.reason || 'agent ended the session');
      case 'error':
        if (msg.code === 'offline') return this.done('Agent is offline. Is rdesk-agent running?');
        return this.done(msg.message || 'server error');
    }
  }

  async answer(offerSdp) {
    // ?relay=1 forces the TURN relay, to test the path that firewalled and
    // VPN users get.
    const relayOnly = new URLSearchParams(location.search).get('relay') === '1';
    const pc = (this.pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
      iceTransportPolicy: relayOnly ? 'relay' : 'all',
    }));
    const channels = {};

    pc.ontrack = (e) => {
      // Ask the browser to play frames as soon as they decode.
      try {
        e.receiver.jitterBufferTarget = 0;
      } catch {}
      try {
        e.receiver.playoutDelayHint = 0;
      } catch {}
      video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      video.play().catch(() => {});
    };
    pc.ondatachannel = (e) => {
      channels[e.channel.label] = e.channel;
      if (e.channel.label === 'input') {
        e.channel.onmessage = (m) => this.onAgentMessage(JSON.parse(m.data));
      } else if (e.channel.label === 'file') {
        this.files = attachFiles(e.channel, transferUi);
      } else if (e.channel.label === 'mouse') {
        // RTT probe for the agent's bitrate control: echo immediately.
        e.channel.onmessage = (m) => {
          const msg = JSON.parse(m.data);
          if (msg.t === 'ping' && e.channel.readyState === 'open') e.channel.send(JSON.stringify({ t: 'pong', ts: msg.ts }));
        };
      }
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send({ type: 'ice', candidate: e.candidate.candidate, sdpMLineIndex: e.candidate.sdpMLineIndex ?? 0 });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        attempt = 0;
        overlay.hidden = true;
        $('toolbar').hidden = false;
        video.focus();
      } else if (pc.connectionState === 'failed') {
        this.done('network path failed (is a TURN relay configured?)');
      }
    };
    video.onloadedmetadata = () => this.maybeFit(false);

    this.detachInput = attachInput(video, channels, remoteCursor, {
      remoteClipPending: () => pendingClip !== null,
      pasteFiles: (files) => (this.files ? this.files.pasteFiles(files) : Promise.reject(new Error('not connected'))),
    });
    this.statsTimer = setInterval(() => this.updateStats(), 1000);

    await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    const sdp = pc.localDescription.sdp;
    this.send({ type: 'answer', sdp, mac: await mac(this.key, 'answer', this.sid, sdp) });
    this.channels = channels;
  }

  onAgentMessage(msg) {
    if (msg.t === 'cursor') {
      remoteCursor.set(msg);
    } else if (msg.t === 'rate') {
      this.rate = msg;
    } else if (msg.t === 'clip' && typeof msg.text === 'string') {
      writeLocalClipboard({ text: msg.text });
    } else if (msg.t === 'clipimg') {
      const png = incomingImage.add(msg);
      if (png) writeLocalClipboard({ png });
    }
  }

  /** Ask the agent to match the remote screen to this window (once per session). */
  maybeFit(force) {
    const dc = this.channels?.input;
    if (!dc || dc.readyState !== 'open') return;
    // Round down: a remote screen larger than the window would be scaled down a bit.
    const w = Math.floor(window.innerWidth / 8) * 8;
    const h = Math.floor(window.innerHeight / 8) * 8;
    const off = Math.abs(video.videoWidth - w) > 32 || Math.abs(video.videoHeight - h) > 32;
    if ((force || (off && !resizedThisSession)) && localStorage.getItem('rdesk.autofit') !== '0') {
      resizedThisSession = true;
      dc.send(JSON.stringify({ t: 'resize', w, h }));
    }
  }

  async updateStats() {
    if (statsEl.hidden || !this.pc) return;
    const report = await this.pc.getStats();
    let rtt = '-';
    let fps = '-';
    let kbps = '-';
    let lost = '-';
    let codec = '-';
    let jitter = '-';
    let repair = '';
    let path = '';
    report.forEach((r) => {
      if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
        if (r.currentRoundTripTime != null) rtt = `${Math.round(r.currentRoundTripTime * 1000)} ms`;
        // How media travels: direct UDP, or via the TURN relay (and how we
        // reach the relay: udp, tcp or tls).
        const local = report.get(r.localCandidateId);
        if (local) path = local.candidateType === 'relay' ? `  via relay (${local.relayProtocol ?? '?'})` : `  direct (${local.protocol})`;
      }
      if (r.type === 'inbound-rtp' && r.kind === 'video') {
        fps = r.framesPerSecond ?? '-';
        lost = r.packetsLost;
        if (r.jitterBufferEmittedCount) jitter = `${Math.round((r.jitterBufferDelay / r.jitterBufferEmittedCount) * 1000)} ms`;
        if (this.lastBytes != null) kbps = Math.round(((r.bytesReceived - this.lastBytes) * 8) / 1000);
        this.lastBytes = r.bytesReceived;
        codec = report.get(r.codecId)?.mimeType ?? '-';
        // Loss repair: FEC packets received / used, retransmission (NACK) and
        // keyframe (PLI) requests, and picture freezes.
        repair = `\nfec ${r.fecPacketsReceived ?? '-'} (${r.fecPacketsDiscarded ?? 0} unused)  nack ${r.nackCount ?? '-'}  pli ${r.pliCount ?? '-'}  freezes ${r.freezeCount ?? '-'}`;
      }
    });
    const r = this.rate;
    const target = r ? `\ntarget ${r.kbps} kbps${r.fast ? ' (LAN)' : ''}  queue ${r.queueMs ?? '-'} ms\nagent rtt ${r.rttMs ?? '-'} ms  loss ${r.loss}%` : '';
    statsEl.textContent = `${video.videoWidth}x${video.videoHeight}  ${codec}${path}\nrtt ${rtt}  fps ${fps}\n${kbps} kbps  lost ${lost}\njitter buf ${jitter}${repair}${target}`;
  }
}

// Remote clipboard -> local. Browsers only allow writing while the page has
// focus; if it doesn't (you switched apps right after copying), keep the item
// ({text} or {png}) and write it when the window is focused again.
let pendingClip = null;
function writeLocalClipboard(item) {
  pendingClip = item;
  const write = item.png
    ? navigator.clipboard?.write([new ClipboardItem({ 'image/png': item.png })])
    : navigator.clipboard?.writeText(item.text);
  write
    ?.then(() => {
      if (pendingClip === item) pendingClip = null;
    })
    .catch(() => {});
}

// Reassembles a clipboard image the agent sends in chunks.
const incomingImage = {
  id: null,
  parts: [],
  /** Returns a PNG Blob after the last chunk. */
  add(msg) {
    if (msg.n === 0) {
      this.id = msg.id;
      this.parts = [];
    }
    if (msg.id !== this.id || msg.n !== this.parts.length) return null; // out of sequence
    this.parts.push(Uint8Array.from(atob(msg.d), (c) => c.charCodeAt(0)));
    if (this.parts.length < msg.of) return null;
    const png = new Blob(this.parts, { type: 'image/png' });
    this.parts = [];
    return png;
  },
};
window.addEventListener('focus', () => {
  if (pendingClip !== null) writeLocalClipboard(pendingClip);
});

// Toolbar and shortcuts
$('btn-fullscreen').onclick = async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  await document.documentElement.requestFullscreen().catch(() => {});
  // In fullscreen, Chromium lets us capture Esc, Alt-Tab, Meta, etc.
  await navigator.keyboard?.lock?.().catch(() => {});
  video.focus();
};
$('btn-resume').onclick = () => {
  attempt = 0;
  connect();
};
$('btn-fit').onclick = () => {
  resizedThisSession = false;
  session?.maybeFit(true);
};
// Files: the upload button, and dropping files anywhere on the page.
const pickFile = $('file-pick');
$('btn-upload').onclick = () => pickFile.click();
pickFile.onchange = () => {
  if (pickFile.files.length) uploadFiles([...pickFile.files], 0);
  pickFile.value = '';
  video.focus();
};
function uploadFiles(files, folders) {
  if (folders) transferUi.notice('Folders can’t be uploaded yet; drop the files inside them');
  if (!files.length) return;
  if (!session?.files) return transferUi.notice('Not connected');
  session.files.upload(files);
}
const dropzone = $('dropzone');
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || !session?.files) return;
  e.preventDefault();
  dragDepth++;
  dropzone.hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); // allow dropping (otherwise the browser opens the file)
  e.dataTransfer.dropEffect = session?.files ? 'copy' : 'none';
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    dropzone.hidden = true;
  }
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropzone.hidden = true;
  const { files, folders } = plainFiles(e.dataTransfer);
  uploadFiles(files, folders);
  video.focus();
});

const toggleStats = () => (statsEl.hidden = !statsEl.hidden);
$('btn-stats').onclick = toggleStats;
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.altKey && e.shiftKey && e.code === 'KeyS') toggleStats();
});
let fitTimer;
window.addEventListener('resize', () => {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => {
    resizedThisSession = false;
    session?.maybeFit(false);
  }, 600);
});

connect();
