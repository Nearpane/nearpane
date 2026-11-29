// One remote desktop: signaling, end-to-end auth, WebRTC receive, reconnects.
// Plain TS driving the <video> directly (no React in the input/media path);
// the page component renders the chrome around it from the callbacks.

import { importDeviceKey, mac, randomNonce, verifyMac } from '@rdesk/protocol';
import { createRemoteCursor, type RemoteCursor } from './cursor';
import { attachFiles, createTransferUi, type FileChannel, type TransferUi } from './files';
import { attachInput, type Channels } from './input';
import { loadPrefs, savePrefs, type Prefs } from './prefs';
import { judge, type Quality } from './quality';

export interface Status {
  text: string;
  detail?: string;
  error?: boolean;
  /** Not retrying on its own; offer a Reconnect button. */
  idle?: boolean;
}

export interface RemoteView {
  video: HTMLVideoElement;
  cursorImg: HTMLImageElement;
  transfers: HTMLElement;
  /** null: connected (hide the overlay). */
  onStatus(s: Status | null): void;
  /** Toolbar visibility. */
  onToolbar(visible: boolean): void;
  statsVisible(): boolean;
  onStats(text: string): void;
  /** Round trip to the remote machine in ms, about once a second while connected. */
  onRtt?(ms: number | null): void;
  /** How the connection is doing, about once a second while connected. */
  onQuality?(q: Quality | null): void;
  /** What this session offers: a TURN relay to choose, remote sound. */
  onFeatures?(f: { relay: boolean; sound: boolean }): void;
  /** No key and no pass, and not logged in: send them to the login page. */
  onLoginNeeded(): void;
  /** The remembered key failed: stop using it. */
  onKeyRejected(): void;
}

type SignalMsg = { type: string; [k: string]: any };

export class RemoteController {
  private attempt = 0;
  private session: Session | null = null;
  private stopped = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  resizedThisSession = false;
  readonly cursor: RemoteCursor;
  prefs: Prefs = loadPrefs();
  /** Plays the remote sound, apart from the video so it can stay muted. */
  readonly audio = new Audio();
  readonly transfers: TransferUi;
  /** Remote clipboard item waiting for this window to get focus. */
  pendingClip: { text?: string; png?: Blob } | null = null;

  constructor(
    readonly deviceId: string,
    /** Device key from the link, or null to use a server pass. */
    private readonly linkKey: string | null,
    readonly view: RemoteView,
    /** A share link's token (/s/<token>): the server gives a pass for it. */
    readonly shareToken: string | null = null,
  ) {
    this.cursor = createRemoteCursor(view.video, view.cursorImg);
    this.transfers = createTransferUi(view.transfers);
    window.addEventListener('focus', this.onFocus);
  }

  private onFocus = () => {
    if (this.pendingClip) this.writeLocalClipboard(this.pendingClip);
  };

  start() {
    void this.connect();
  }

  setRoute(route: Prefs['route']) {
    if (route === this.prefs.route) return;
    this.save({ route });
    this.resume(); // the route is chosen when the connection is made
  }

  setScale(scale: Prefs['scale']) {
    this.save({ scale });
    this.fit();
  }

  /** Call from a click: browsers only start sound on a user gesture. */
  setSound(sound: boolean) {
    this.save({ sound });
    this.session?.applySound();
  }

  private save(change: Partial<Prefs>) {
    this.prefs = { ...this.prefs, ...change };
    savePrefs(this.prefs);
  }

  stop() {
    this.stopped = true;
    this.audio.srcObject = null;
    clearTimeout(this.retryTimer);
    this.session?.close();
    this.cursor.dispose();
    window.removeEventListener('focus', this.onFocus);
  }

  resume() {
    this.attempt = 0;
    void this.connect();
  }

  fit() {
    this.resizedThisSession = false;
    this.session?.maybeFit(true);
  }

  /** Ctrl+Alt+Del on the remote (browsers can't send it as keys). */
  sendSas() {
    this.session?.sendInput({ t: 'sas' });
    this.view.video.focus();
  }

  /** Send one input message (keys, clicks) on the reliable channel. */
  input(msg: object) {
    this.session?.sendInput(msg);
  }

  /** Whether the agent types text itself (`{t:'text'}`), whatever its keyboard layout. */
  get typesText() {
    return this.session?.caps.text ?? false;
  }

  /** A right click where the remote pointer is now. */
  rightClick() {
    this.session?.sendInput({ t: 'md', b: 2 });
    this.session?.sendInput({ t: 'mu', b: 2 });
  }

  /** The window was resized: refit once it settles. */
  windowResized() {
    this.resizedThisSession = false;
    this.session?.maybeFit(false);
  }

  get files(): FileChannel | null {
    return this.session?.files ?? null;
  }

  upload(files: File[], folders: number) {
    if (folders) this.transfers.notice('Folders can’t be uploaded yet; drop the files inside them');
    if (!files.length) return;
    if (!this.files) return this.transfers.notice('Not connected');
    void this.files.upload(files);
  }

  private async connect() {
    if (this.stopped) return;
    let key: CryptoKey | null = null;
    if (this.linkKey) {
      try {
        key = await importDeviceKey(this.linkKey);
      } catch {
        return this.view.onStatus({ text: 'Invalid link', detail: 'The key in this link is malformed.', error: true });
      }
    }
    this.session?.close();
    const s = (this.session = new Session(this, key));
    try {
      await s.run();
    } catch (e) {
      console.warn('session ended:', e);
    }
    if (this.session !== s || this.stopped) return; // superseded
    if (s.fatal === 'no access' && this.shareToken) {
      return this.view.onStatus({
        text: 'No access',
        detail: 'This desktop accepts only its own connect link now, so share links don’t work. Ask whoever sent it.',
        error: true,
      });
    }
    if (s.fatal === 'no access') {
      // No key in the link and no pass from the server: log in, or this
      // account can't open this desktop.
      const me = await fetch('/api/me').catch(() => null);
      if (me?.status === 401) return this.view.onLoginNeeded();
      return this.view.onStatus({
        text: 'No access',
        detail: "Your account can't open this desktop from the dashboard (it isn't in your account, or it's set to link only). Use its full connect link.",
        error: true,
      });
    }
    if (s.fatal) {
      // Don't keep retrying a remembered key the agent has rejected.
      this.view.onKeyRejected();
      return this.view.onStatus({ text: s.fatal, error: true });
    }
    if (s.reason === 'another browser connected') {
      // Don't reconnect on our own: two open tabs would keep kicking each other off.
      this.view.onToolbar(false);
      return this.view.onStatus({
        text: 'Opened somewhere else',
        detail: 'This desktop is now being viewed in another tab or on another device.',
        idle: true,
      });
    }
    const delay = s.reason === 'resize' ? 200 : Math.min(30_000, 1000 * 2 ** Math.min(this.attempt++, 5));
    this.view.onStatus({
      text: s.reason === 'resize' ? 'Resizing…' : 'Reconnecting…',
      detail: s.reason && s.reason !== 'resize' ? s.reason : '',
    });
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  }

  connected() {
    this.attempt = 0;
    this.view.onStatus(null);
    this.view.onToolbar(true);
    this.view.video.focus();
  }

  // Remote clipboard -> local. Browsers only allow writing while the page has
  // focus; if it doesn't (you switched apps right after copying), keep the
  // item and write it when the window is focused again.
  writeLocalClipboard(item: { text?: string; png?: Blob }) {
    this.pendingClip = item;
    const write = item.png
      ? navigator.clipboard?.write([new ClipboardItem({ 'image/png': item.png })])
      : navigator.clipboard?.writeText(item.text ?? '');
    write
      ?.then(() => {
        if (this.pendingClip === item) this.pendingClip = null;
      })
      .catch(() => {});
  }
}

class Session {
  reason = '';
  fatal = '';
  closed = false;
  files: FileChannel | null = null;
  /** What the agent said it understands beyond keys and clicks. */
  caps = { text: false, audio: false };
  private lossWindow: number[] = [];
  private ws!: WebSocket;
  private pc: RTCPeerConnection | null = null;
  private channels: Channels = {};
  private sid = '';
  private cnonce = '';
  private iceServers: RTCIceServer[] = [];
  private detachInput?: () => void;
  private statsTimer?: ReturnType<typeof setInterval>;
  private done!: (reason: string) => void;
  private rate: { kbps: number; fast?: boolean; queueMs?: number; rttMs?: number; loss: number } | null = null;
  private lastBytes: number | null = null;
  private lastAudioBytes: number | null = null;
  private incomingImage = { id: null as number | null, parts: [] as Uint8Array<ArrayBuffer>[] };

  constructor(
    private readonly ctl: RemoteController,
    private key: CryptoKey | null,
  ) {}

  /** Tell the agent whether to send sound, and play or stop it here. */
  applySound() {
    const on = this.ctl.prefs.sound && this.caps.audio;
    const dc = this.channels.input;
    if (this.caps.audio && dc?.readyState === 'open') dc.send(JSON.stringify({ t: 'audio', on }));
    if (on) this.ctl.audio.play().catch(() => {});
    else this.ctl.audio.pause();
  }

  private features() {
    const urls = this.iceServers.flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]));
    this.ctl.view.onFeatures?.({ relay: urls.some((u) => /^turns?:/.test(u)), sound: this.caps.audio });
  }

  close() {
    this.closed = true;
    this.ctl.view.onQuality?.(null);
    this.detachInput?.();
    clearInterval(this.statsTimer);
    this.pc?.close();
    this.ws?.close();
  }

  run() {
    return new Promise<void>((resolve) => {
      this.done = (reason) => {
        if (this.closed) return;
        this.reason ||= reason;
        this.close();
        resolve();
      };
      this.ctl.view.onStatus({ text: 'Connecting…' });
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const share = this.ctl.shareToken ? `&share=${encodeURIComponent(this.ctl.shareToken)}` : '';
      this.ws = new WebSocket(`${proto}://${location.host}/ws/client?id=${encodeURIComponent(this.ctl.deviceId)}${share}`);
      this.ws.onmessage = (ev) => this.onSignal(JSON.parse(ev.data)).catch((e) => this.done(String(e)));
      this.ws.onclose = () => this.done('connection to server closed');
      this.ws.onerror = () => this.done('cannot reach server');
    });
  }

  private send(msg: object) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private async onSignal(msg: SignalMsg) {
    switch (msg.type) {
      case 'config': {
        this.sid = msg.sid;
        this.iceServers = msg.iceServers;
        this.features();
        this.cnonce = randomNonce();
        let pass: string | undefined;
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
        this.ctl.view.onStatus({ text: 'Authenticating…' });
        this.send({ type: 'hello', cnonce: this.cnonce, ...(pass ? { pass } : {}) });
        break;
      }
      case 'challenge': {
        // The agent must prove it holds the key before we reveal anything.
        if (!(await verifyMac(this.key!, 'agent', this.sid, this.cnonce, msg.proof))) {
          this.fatal = "Key mismatch: this link's key doesn't match the agent. It's probably an old link (run `rdesk-agent link` for the current one).";
          return this.done('agent auth failed');
        }
        this.send({ type: 'auth', mac: await mac(this.key!, 'client', this.sid, msg.nonce) });
        this.ctl.view.onStatus({ text: 'Starting stream…' });
        break;
      }
      case 'offer': {
        if (!(await verifyMac(this.key!, 'offer', this.sid, msg.sdp, msg.mac))) {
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
        // Ended from the dashboard: don't reconnect on our own.
        if (msg.reason?.startsWith('disconnected by ')) this.fatal = `${msg.reason[0].toUpperCase()}${msg.reason.slice(1)}.`;
        if (msg.reason === 'the share link was revoked') this.fatal = 'The share link was revoked.';
        return this.done(msg.reason || 'agent ended the session');
      case 'error':
        if (msg.code === 'offline') return this.done('Agent is offline. Is rdesk-agent running?');
        if (msg.code === 'share') {
          this.fatal = 'This share link has expired or was revoked. Ask for a new one.';
          return this.done('share link');
        }
        return this.done(msg.message || 'server error');
    }
  }

  private async answer(offerSdp: string) {
    const { video } = this.ctl.view;
    // The toolbar's choice, or ?relay=1: force the TURN relay.
    const relayOnly = this.ctl.prefs.route === 'relay' || new URLSearchParams(location.search).get('relay') === '1';
    const pc = (this.pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
      iceTransportPolicy: relayOnly ? 'relay' : 'all',
    }));
    const channels: Channels = {};

    pc.ontrack = (e) => {
      // Ask the browser to play frames as soon as they decode.
      const r = e.receiver as RTCRtpReceiver & { jitterBufferTarget?: number; playoutDelayHint?: number };
      try {
        r.jitterBufferTarget = 0;
      } catch {
        // unsupported
      }
      try {
        r.playoutDelayHint = 0;
      } catch {
        // unsupported
      }
      if (e.track.kind === 'audio') {
        this.ctl.audio.srcObject = new MediaStream([e.track]);
        if (this.ctl.prefs.sound) this.ctl.audio.play().catch(() => {});
        return;
      }
      video.srcObject = new MediaStream([e.track]);
      video.play().catch(() => {});
    };
    pc.ondatachannel = (e) => {
      channels[e.channel.label] = e.channel;
      if (e.channel.label === 'input') {
        e.channel.onmessage = (m) => this.onAgentMessage(JSON.parse(m.data));
      } else if (e.channel.label === 'file') {
        this.files = attachFiles(e.channel, this.ctl.transfers);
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
      if (pc.connectionState === 'connected') this.ctl.connected();
      else if (pc.connectionState === 'failed') this.done('network path failed (is a TURN relay configured?)');
    };
    video.onloadedmetadata = () => this.maybeFit(false);

    this.detachInput = attachInput(video, channels, this.ctl.cursor, {
      remoteClipPending: () => this.ctl.pendingClip !== null,
      pasteFiles: (files) => (this.files ? this.files.pasteFiles(files) : Promise.reject(new Error('not connected'))),
    });
    this.statsTimer = setInterval(() => void this.updateStats(), 1000);

    await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
    await pc.setLocalDescription(await pc.createAnswer());
    const sdp = pc.localDescription!.sdp;
    this.send({ type: 'answer', sdp, mac: await mac(this.key!, 'answer', this.sid, sdp) });
    this.channels = channels;
  }

  private onAgentMessage(msg: any) {
    if (msg.t === 'caps') {
      this.caps = { text: msg.text === true, audio: msg.audio === true };
      this.features();
      this.applySound();
    } else if (msg.t === 'cursor') {
      this.ctl.cursor.set(msg);
    } else if (msg.t === 'rate') {
      this.rate = msg;
    } else if (msg.t === 'clip' && typeof msg.text === 'string') {
      this.ctl.writeLocalClipboard({ text: msg.text });
    } else if (msg.t === 'clipimg') {
      const png = this.addImageChunk(msg);
      if (png) this.ctl.writeLocalClipboard({ png });
    }
  }

  /** Reassembles a clipboard image the agent sends in chunks; a PNG after the last. */
  private addImageChunk(msg: { id: number; n: number; of: number; d: string }): Blob | null {
    const img = this.incomingImage;
    if (msg.n === 0) {
      img.id = msg.id;
      img.parts = [];
    }
    if (msg.id !== img.id || msg.n !== img.parts.length) return null; // out of sequence
    img.parts.push(Uint8Array.from(atob(msg.d), (c) => c.charCodeAt(0)));
    if (img.parts.length < msg.of) return null;
    const png = new Blob(img.parts, { type: 'image/png' });
    img.parts = [];
    return png;
  }

  sendInput(msg: object) {
    const dc = this.channels.input;
    if (dc && dc.readyState === 'open') dc.send(JSON.stringify(msg));
  }

  /** Ask the agent to match the remote screen to this window (once per session). */
  maybeFit(force: boolean) {
    const dc = this.channels.input;
    if (!dc || dc.readyState !== 'open') return;
    const { video } = this.ctl.view;
    // Round down: a remote screen larger than the window would be scaled down a bit.
    const { scale } = this.ctl.prefs;
    const w = Math.floor((window.innerWidth * scale) / 8) * 8;
    const h = Math.floor((window.innerHeight * scale) / 8) * 8;
    const off = Math.abs(video.videoWidth - w) > 32 || Math.abs(video.videoHeight - h) > 32;
    let autofit = true;
    try {
      autofit = localStorage.getItem('rdesk.autofit') !== '0';
    } catch {
      // storage blocked: default on
    }
    if ((force || (off && !this.ctl.resizedThisSession)) && autofit) {
      this.ctl.resizedThisSession = true;
      dc.send(JSON.stringify({ t: 'resize', w, h }));
    }
  }

  private async updateStats() {
    if (!this.pc) return;
    const report = await this.pc.getStats();
    let rttMs: number | null = null;
    report.forEach((r) => {
      if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && r.currentRoundTripTime != null) rttMs = Math.round(r.currentRoundTripTime * 1000);
    });
    this.ctl.view.onRtt?.(rttMs);
    if (this.rate) {
      // Loss over the last few reports, so one bad second doesn't flash red.
      this.lossWindow = [...this.lossWindow.slice(-4), this.rate.loss];
      const loss = this.lossWindow.reduce((a, b) => a + b, 0) / this.lossWindow.length;
      this.ctl.view.onQuality?.(judge(rttMs ?? this.rate.rttMs ?? null, loss));
    }
    if (!this.ctl.view.statsVisible()) return;
    const { video } = this.ctl.view;
    let rtt = '-';
    let fps: string | number = '-';
    let kbps: string | number = '-';
    let lost: string | number = '-';
    let codec = '-';
    let jitter = '-';
    let repair = '';
    let path = '';
    let audio = '';
    report.forEach((r) => {
      if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
        if (r.currentRoundTripTime != null) rtt = `${Math.round(r.currentRoundTripTime * 1000)} ms`;
        // How media travels: direct UDP, or via the TURN relay (and how we
        // reach the relay: udp, tcp or tls).
        const local = report.get(r.localCandidateId);
        if (local) path = local.candidateType === 'relay' ? `  via relay (${local.relayProtocol ?? '?'})` : `  direct (${local.protocol})`;
      }
      if (r.type === 'inbound-rtp' && r.kind === 'audio') {
        const sound = this.lastAudioBytes != null ? Math.round(((r.bytesReceived - this.lastAudioBytes) * 8) / 1000) : '-';
        this.lastAudioBytes = r.bytesReceived;
        audio = `\nsound ${sound} kbps  level ${r.audioLevel != null ? r.audioLevel.toFixed(3) : '-'}`;
      }
      if (r.type === 'inbound-rtp' && r.kind === 'video') {
        fps = r.framesPerSecond ?? '-';
        lost = r.packetsLost;
        if (r.jitterBufferEmittedCount) jitter = `${Math.round((r.jitterBufferDelay / r.jitterBufferEmittedCount) * 1000)} ms`;
        if (this.lastBytes != null) kbps = Math.round(((r.bytesReceived - this.lastBytes) * 8) / 1000);
        this.lastBytes = r.bytesReceived;
        codec = report.get(r.codecId)?.mimeType ?? '-';
        // Loss repair: FEC packets received / used, retransmission (NACK) and
        // keyframe (PLI) requests, and picture freezes (still-screen pauses count too).
        repair = `\nfec ${r.fecPacketsReceived ?? '-'} (${r.fecPacketsDiscarded ?? 0} unused)  nack ${r.nackCount ?? '-'}  pli ${r.pliCount ?? '-'}  freezes ${r.freezeCount ?? '-'}`;
      }
    });
    const r = this.rate;
    const target = r ? `\ntarget ${r.kbps} kbps${r.fast ? ' (LAN)' : ''}  queue ${r.queueMs ?? '-'} ms\nagent rtt ${r.rttMs ?? '-'} ms  loss ${r.loss}%` : '';
    this.ctl.view.onStats(`${video.videoWidth}x${video.videoHeight}  ${codec}${path}\nrtt ${rtt}  fps ${fps}\n${kbps} kbps  lost ${lost}\njitter buf ${jitter}${repair}${audio}${target}`);
  }
}
