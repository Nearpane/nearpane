// One remote desktop: signaling, end-to-end auth, WebRTC receive, reconnects.
// Plain TS driving the <video> directly (no React in the input/media path);
// the page component renders the chrome around it from the callbacks.

import { importDeviceKey, mac, randomNonce, verifyMac } from '@rdesk/protocol';
import { createRemoteCursor, type RemoteCursor } from './cursor';
import { createPeoplePointers, type PeoplePointers } from './pointers';
import { attachFiles, createTransferUi, type FileChannel, type TransferUi } from './files';
import { attachInput, type Channels } from './input';
import { loadPrefs, savePrefs, type Prefs } from './prefs';
import { LatencyMeter, type LatencySummary } from './latency';
import { judge, type Quality } from './quality';
import { PathReporter } from './usage';
import { nearestRelay, type RelayChoice, relayHost } from './relay';
import { reasonText, tr } from './text';

export interface Features {
  /** A TURN relay is set up. */
  relay: boolean;
  /** Automatic route is using the relay right now (it lost fewer packets). */
  autoRelay: boolean;
  sound: boolean;
  /** The agent takes picture and frame-rate preferences. */
  view: boolean;
}

/** Automatic route: lose this much (%, averaged) on a direct path... */
const AUTO_RELAY_LOSS = 6;
/** ...for this many seconds in a row, and the relay is tried. */
const AUTO_RELAY_AFTER_S = 15;
/** The relay is judged on this many seconds, after a few to settle. */
const AUTO_RELAY_TRIAL_S = 20;
const AUTO_RELAY_SETTLE_S = 5;
/** A connection not up by then is given up on (and retried). */
const CONNECT_TIMEOUT_MS = 20_000;

/** Who is watching this desktop, and who of them controls it (agent's `{t:'room'}`). */
export interface Room {
  people: string[];
  /** Each one's colour number (pointers.ts), theirs while they are here. */
  colors: number[];
  /** This browser, in `people`. */
  me: number;
  /** Who controls it; null: nobody (the next click or key takes it). */
  holder: number | null;
}

export interface Status {
  text: string;
  detail?: string;
  error?: boolean;
  /** Not retrying on its own; offer a Reconnect button. */
  idle?: boolean;
  /** The Reconnect button's label, if not "Reconnect here". */
  action?: string;
  /** What that button does, if not reconnecting as before. */
  run?: () => void;
}

export interface RemoteView {
  video: HTMLVideoElement;
  cursorImg: HTMLImageElement;
  /** Holds the other people's pointers. */
  pointers: HTMLElement;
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
  onFeatures?(f: Features): void;
  /** Who is watching and who controls the desktop; null when not connected. */
  onRoom?(r: Room | null): void;
  /** Input from here was ignored: `holder` is still using the desktop. */
  onBusy?(holder: string): void;
  /** No key and no pass, and not logged in: send them to the login page. */
  onLoginNeeded(): void;
  /** The remembered key failed: stop using it. */
  onKeyRejected(): void;
}

type SignalMsg = { type: string; [k: string]: any };

/** What the viewer measures, for bench scripts (bench/latency.mjs). Counters are totals. */
export interface BenchSnapshot {
  latency: LatencySummary | null;
  width: number;
  height: number;
  codec: string | null;
  encoder: string | null;
  route: 'direct' | 'relay';
  rttMs: number | null;
  fps: number;
  kbps: number | null;
  packetsLost: number;
  nack: number;
  pli: number;
  freezes: number;
  targetKbps: number | null;
  agentLossPct: number | null;
}

declare global {
  interface Window {
    /** Set while a session shows video. */
    rdeskBench?: { owner: unknown; snapshot(windowMs?: number): BenchSnapshot | null; reset(): void };
  }
}

export class RemoteController {
  private attempt = 0;
  private session: Session | null = null;
  private stopped = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  resizedThisSession = false;
  /** When this browser last asked for its size with the fit button. */
  private fitAskedAt = 0;
  /** Reconnecting after someone else resized the screen: don't resize it back. */
  keepSize = false;
  room: Room | null = null;
  readonly cursor: RemoteCursor;
  readonly pointers: PeoplePointers;
  prefs: Prefs = loadPrefs();
  /** Plays the remote sound, apart from the video so it can stay muted. */
  readonly audio = new Audio();
  readonly transfers: TransferUi;
  /** Remote clipboard item waiting for this window to get focus. */
  pendingClip: { text?: string; png?: Blob } | null = null;
  /**
   * Automatic route trying the relay instead of a lossy direct path: 'off'
   * (direct), 'trying' (on the relay, measuring), 'on' (the relay was
   * better: stay), 'done' (it wasn't: direct, and not tried again).
   */
  autoRelay: 'off' | 'trying' | 'on' | 'done' = 'off';
  private poorSecs = 0;
  private trial: { directLoss: number; directRtt: number | null; loss: number[]; rtt: number[] } | null = null;

  constructor(
    readonly deviceId: string,
    /** Device key from the link, or null to use a server pass. */
    private readonly linkKey: string | null,
    readonly view: RemoteView,
    /** A share link's token (/s/<token>): the server gives a pass for it. */
    readonly shareToken: string | null = null,
  ) {
    this.cursor = createRemoteCursor(view.video, view.cursorImg);
    this.pointers = createPeoplePointers(view.video, view.pointers);
    this.transfers = createTransferUi(view.transfers);
    window.addEventListener('focus', this.onFocus);
    window.addEventListener('pagehide', this.onPageHide);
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
    this.autoRelay = 'off';
    this.poorSecs = 0;
    this.closing('route changed');
    this.resume(); // the route is chosen when the connection is made
  }

  /**
   * The account's relay choice changed (the server sends a connection only
   * the chosen relay's addresses): reconnect if media goes through a relay.
   */
  relayChanged() {
    if (!this.relayOnly && !this.session?.viaRelay) return;
    this.closing('relay changed');
    this.resume();
  }

  setScale(scale: Prefs['scale']) {
    this.save({ scale });
    this.fit();
  }

  setPicture(picture: Prefs['picture']) {
    this.save({ picture });
    this.session?.applyView();
  }

  setFps(fps: Prefs['fps']) {
    this.save({ fps });
    this.session?.applyView();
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

  /** Why the current connection is being replaced (the agent is told). */
  private closing(reason: string) {
    if (this.session) this.session.reason ||= reason;
  }

  private onPageHide = () => {
    this.closing('page closed');
    this.session?.close();
  };

  stop() {
    this.closing('viewer closed');
    window.removeEventListener('pagehide', this.onPageHide);
    this.stopped = true;
    this.audio.srcObject = null;
    clearTimeout(this.retryTimer);
    this.session?.close();
    this.cursor.dispose();
    this.pointers.dispose();
    window.removeEventListener('focus', this.onFocus);
  }

  resume() {
    this.attempt = 0;
    void this.connect();
  }

  fit() {
    this.resizedThisSession = false;
    this.fitAskedAt = performance.now();
    this.session?.maybeFit(true);
  }

  /** Take control of the desktop (others watching; see collab.rs in the agent). */
  takeControl() {
    this.session?.sendInput({ t: 'control', take: true });
    this.view.video.focus();
  }

  /** Let the others take control at once. */
  releaseControl() {
    this.session?.sendInput({ t: 'control', release: true });
  }

  /** The agent said who is here. */
  setRoom(room: Room | null) {
    this.room = room;
    this.cursor.watch(room !== null && room.people.length > 1 && room.holder !== room.me);
    this.pointers.setRoom(room);
    this.view.onRoom?.(room);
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
    if (folders) this.transfers.notice(tr('noFolderUpload'));
    if (!files.length) return;
    if (!this.files) return this.transfers.notice(tr('notConnected'));
    void this.files.upload(files);
  }

  private async connect() {
    if (this.stopped) return;
    let key: CryptoKey | null = null;
    if (this.linkKey) {
      try {
        key = await importDeviceKey(this.linkKey);
      } catch {
        return this.view.onStatus({ text: tr('invalidLink'), detail: tr('malformedKey'), error: true });
      }
      // Stopped while the key was imported (React runs effects twice in
      // development): don't open a session nobody will close. The agent
      // keeps every viewer now, so it would linger as a second person.
      if (this.stopped) return;
    }
    this.session?.close();
    const s = (this.session = new Session(this, key));
    try {
      await s.run();
    } catch (e) {
      console.warn('session ended:', e);
    }
    if (this.session !== s || this.stopped) return; // superseded
    if (this.autoRelay === 'trying' && !s.wasConnected) {
      // The relay didn't work at all: back to direct, and don't try again.
      console.info('route: the relay did not connect; going back');
      this.autoRelay = 'done';
      this.trial = null;
    }
    if (s.fatal === 'no access' && this.shareToken) {
      return this.view.onStatus({
        text: tr('noAccess'),
        detail: tr('noAccessShare'),
        error: true,
      });
    }
    if (s.fatal === 'no access') {
      // No key in the link and no pass from the server: log in, or this
      // account can't open this desktop.
      const me = await fetch('/api/me').catch(() => null);
      if (me?.status === 401) return this.view.onLoginNeeded();
      return this.view.onStatus({
        text: tr('noAccess'),
        detail: tr('noAccessAccount'),
        error: true,
      });
    }
    if (s.fatal) {
      // Don't keep retrying a remembered key the agent has rejected.
      this.view.onKeyRejected();
      return this.view.onStatus({ text: s.fatal, error: true });
    }
    if (s.reason === 'too many people are viewing this desktop') {
      this.view.onToolbar(false);
      return this.view.onStatus({
        text: tr('tooManyPeople'),
        detail: tr('tooManyPeopleDetail'),
        idle: true,
        action: tr('tryAgain'),
      });
    }
    if (s.reason === 'another browser connected') {
      // Don't reconnect on our own: two open tabs would keep kicking each other off.
      this.view.onToolbar(false);
      return this.view.onStatus({
        text: tr('elsewhere'),
        detail: tr('elsewhereDetail'),
        idle: true,
      });
    }
    if (s.reason === 'signed out') {
      // Logged out of the remote desktop: connecting again opens a new
      // session there, so only when asked.
      this.view.onToolbar(false);
      return this.view.onStatus({
        text: tr('signedOut'),
        detail: tr('signedOutDetail'),
        idle: true,
        action: tr('newSession'),
      });
    }
    if (s.reason === 'the desktop session ended as it started') {
      this.view.onToolbar(false);
      return this.view.onStatus({
        text: tr('didntStart'),
        detail: tr('didntStartDetail'),
        error: true,
        idle: true,
        action: tr('tryAgain'),
      });
    }
    if (s.noPath && this.directOnly && s.relayOffered) {
      // Direct only, and there is no direct path: retrying alone won't help.
      this.view.onToolbar(false);
      return this.view.onStatus({
        text: tr('noDirect'),
        detail: tr('noDirectDetail'),
        error: true,
        idle: true,
        action: tr('useAuto'),
        run: () => this.setRoute('auto'),
      });
    }
    // Someone else resized the screen (the agent restarts for it on Windows):
    // keep their size rather than fit it back to this window.
    if (s.reason === 'resize' && performance.now() - this.fitAskedAt > 30_000) {
      this.keepSize = true;
      this.resizedThisSession = true;
    }
    const delay = s.reason === 'resize' ? 200 : Math.min(30_000, 1000 * 2 ** Math.min(this.attempt++, 5));
    this.view.onStatus({
      text: s.reason === 'resize' ? tr('resizing') : tr('reconnecting'),
      detail: s.reason && s.reason !== 'resize' ? reasonText(s.reason) : '',
    });
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  }

  /** Whether this connection is to go through the relay only. */
  get relayOnly() {
    return (
      this.prefs.route === 'relay' ||
      this.autoRelay === 'trying' ||
      this.autoRelay === 'on' ||
      new URLSearchParams(location.search).get('relay') === '1'
    );
  }

  /** Whether this connection must not use the relay (?relay=1 wins over the menu). */
  get directOnly() {
    return this.prefs.route === 'direct' && !this.relayOnly;
  }

  /**
   * Automatic route, once a second while connected: after a stretch of heavy
   * loss on a direct path, reconnect through the relay; keep it if it loses
   * clearly fewer packets (without adding much delay), else go back.
   */
  checkRoute(onRelay: boolean, lossPct: number, rttMs: number | null, hasRelay: boolean) {
    if (this.prefs.route !== 'auto' || !hasRelay) return;
    if (this.autoRelay === 'off' && !onRelay) {
      this.poorSecs = lossPct >= AUTO_RELAY_LOSS ? this.poorSecs + 1 : 0;
      if (this.poorSecs < AUTO_RELAY_AFTER_S) return;
      this.poorSecs = 0;
      this.autoRelay = 'trying';
      this.trial = { directLoss: lossPct, directRtt: rttMs, loss: [], rtt: [] };
      console.info(`route: ${lossPct.toFixed(1)}% loss direct; trying the relay`);
      this.closing('trying the relay route');
      this.resume();
    } else if (this.autoRelay === 'trying' && onRelay && this.trial) {
      const t = this.trial;
      t.loss.push(lossPct);
      if (rttMs != null) t.rtt.push(rttMs);
      if (t.loss.length < AUTO_RELAY_TRIAL_S) return;
      const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
      const loss = avg(t.loss.slice(AUTO_RELAY_SETTLE_S));
      const rtt = t.rtt.length ? avg(t.rtt.slice(AUTO_RELAY_SETTLE_S)) : null;
      const better = loss < t.directLoss * 0.6 && (rtt == null || t.directRtt == null || rtt < t.directRtt + 150);
      console.info(`route: relay ${loss.toFixed(1)}% loss / ${rtt?.toFixed(0)} ms vs direct ${t.directLoss.toFixed(1)}% / ${t.directRtt} ms: ${better ? 'staying' : 'going back'}`);
      this.trial = null;
      this.autoRelay = better ? 'on' : 'done';
      if (better) this.session?.features();
      else {
        this.closing('back to the direct route');
        this.resume();
      }
    }
  }

  connected() {
    if (this.session) this.session.wasConnected = true;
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
  wasConnected = false;
  fatal = '';
  /** ICE found no working path to the agent. */
  noPath = false;
  /** The server has a relay for this desktop, even if this connection goes without it. */
  relayOffered = false;
  closed = false;
  files: FileChannel | null = null;
  /** What the agent said it understands beyond keys and clicks. */
  caps = { text: false, audio: false, view: false, encoder: '' };
  private lossWindow: number[] = [];
  private ws!: WebSocket;
  private pc: RTCPeerConnection | null = null;
  private channels: Channels = {};
  private sid = '';
  private cnonce = '';
  private iceServers: RTCIceServer[] = [];
  /** Relay names by the host in their addresses (config.relayNames). */
  private relayNames: Record<string, string> = {};
  /** The nearest relay, measured while the handshake runs. */
  private relay: Promise<RelayChoice> | null = null;
  private relayInfo: RelayChoice | null = null;
  private onRelay = false;
  private detachInput?: () => void;
  private statsTimer?: ReturnType<typeof setInterval>;
  private readonly path = new PathReporter((m) => this.send(m));
  private done!: (reason: string) => void;
  private rate: { kbps: number; fast?: boolean; boost?: boolean; queueMs?: number; rttMs?: number; loss: number } | null = null;
  private lastBytes: number | null = null;
  private lastAudioBytes: number | null = null;
  private latency: LatencyMeter | null = null;
  /** The last second's figures, for bench scripts (`window.rdeskBench`). */
  private bench: Omit<BenchSnapshot, 'latency'> | null = null;
  private benchBytes: { bytes: number; at: number } | null = null;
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

  /** Tell the agent the picture and frame-rate preferences. */
  applyView() {
    const dc = this.channels.input;
    if (!this.caps.view || dc?.readyState !== 'open') return;
    dc.send(JSON.stringify({ t: 'view', picture: this.ctl.prefs.picture, fps: this.ctl.prefs.fps }));
  }

  /** Media goes through a TURN relay now. */
  get viaRelay() {
    return this.onRelay;
  }

  get hasRelay() {
    return this.iceServers.some((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => /^turns?:/.test(u)));
  }

  features() {
    const autoRelay = this.ctl.prefs.route === 'auto' && (this.ctl.autoRelay === 'trying' || this.ctl.autoRelay === 'on');
    this.ctl.view.onFeatures?.({ relay: this.relayOffered, autoRelay, sound: this.caps.audio, view: this.caps.view });
  }

  close() {
    this.closed = true;
    this.ctl.view.onQuality?.(null);
    if (this.ctl.room) this.ctl.setRoom(null);
    this.detachInput?.();
    clearInterval(this.statsTimer);
    this.latency?.stop();
    if (window.rdeskBench?.owner === this) delete window.rdeskBench;
    // Tell the agent why, so it can tell this from a broken link; and give
    // the message a moment to leave before the connection goes.
    const dc = this.channels.input;
    const pc = this.pc;
    if (pc && dc?.readyState === 'open') {
      try {
        dc.send(JSON.stringify({ t: 'bye', reason: this.reason || 'closed' }));
      } catch {
        // closing anyway
      }
      setTimeout(() => pc.close(), 200);
    } else pc?.close();
    // And through the server: when the page is reloaded or closed, the message
    // above dies with it, and the agent would keep this viewer (and its
    // control) until the connection times out, next to the reloaded page.
    if (this.ws?.readyState === WebSocket.OPEN) this.send({ type: 'bye', reason: this.reason || 'closed' });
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
      this.ctl.view.onStatus({ text: tr('connecting') });
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const share = this.ctl.shareToken ? `&share=${encodeURIComponent(this.ctl.shareToken)}` : '';
      // Direct only: the server then gives neither side a relay. Leaving it out
      // here alone wouldn't do, as the agent could still come in through its own.
      const route = this.ctl.directOnly ? '&route=direct' : '';
      this.ws = new WebSocket(`${proto}://${location.host}/ws/client?id=${encodeURIComponent(this.ctl.deviceId)}${share}${route}`);
      this.ws.onmessage = (ev) => this.onSignal(JSON.parse(ev.data)).catch((e) => this.done(String(e)));
      // Once connected, the session is peer to peer and doesn't need the
      // server: it carries on if the server restarts or the link to it drops.
      this.ws.onclose = () => {
        if (this.peerToPeer) console.info('lost the server; the session carries on peer to peer');
        else this.done('connection to server closed');
      };
      this.ws.onerror = () => {
        if (!this.peerToPeer) this.done('cannot reach server');
      };
    });
  }

  private get peerToPeer() {
    return this.pc?.connectionState === 'connected';
  }

  private send(msg: object) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private async onSignal(msg: SignalMsg) {
    switch (msg.type) {
      case 'config': {
        this.sid = msg.sid;
        this.iceServers = msg.iceServers;
        this.relayOffered = msg.relay ?? this.hasRelay;
        this.relayNames = msg.relayNames && typeof msg.relayNames === 'object' ? msg.relayNames : {};
        this.relay = nearestRelay(this.iceServers).catch(() => ({ servers: this.iceServers, host: null, rttMs: null }));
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
        this.ctl.view.onStatus({ text: tr('authenticating') });
        this.send({ type: 'hello', cnonce: this.cnonce, ...(pass ? { pass } : {}) });
        break;
      }
      case 'challenge': {
        // The agent must prove it holds the key before we reveal anything.
        if (!(await verifyMac(this.key!, 'agent', this.sid, this.cnonce, msg.proof))) {
          this.fatal = tr('keyMismatch');
          return this.done('agent auth failed');
        }
        // The window's size comes along, so the agent can size the screen
        // before the stream starts (no picture at the old size, no reconnect).
        const fit = this.ctl.keepSize ? null : this.wantedSize();
        this.ctl.keepSize = false;
        this.send({ type: 'auth', mac: await mac(this.key!, 'client', this.sid, msg.nonce), ...(fit ? { fit } : {}) });
        this.ctl.view.onStatus({ text: tr('startingStream') });
        break;
      }
      case 'offer': {
        if (!(await verifyMac(this.key!, 'offer', this.sid, msg.sdp, msg.mac))) {
          this.fatal = tr('tampered');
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
        if (msg.reason === 'this desktop accepts only its connect link') this.fatal = tr('linkOnly');
        if (msg.reason === 'connect pass rejected') this.fatal = tr('passRejected');
        if (msg.reason === 'authentication failed') this.fatal = tr('wrongKey');
        if (msg.reason?.startsWith('too many failed')) this.fatal = tr('tooMany');
        // Ended from the dashboard: don't reconnect on our own.
        if (msg.reason?.startsWith('disconnected by ')) this.fatal = tr('disconnectedBy', { who: msg.reason.slice('disconnected by '.length) });
        if (msg.reason === 'the share link was revoked') this.fatal = tr('shareRevoked');
        return this.done(msg.reason || 'agent ended the session');
      case 'error':
        if (msg.code === 'offline') return this.done('Agent is offline. Is tabdoor-agent running?');
        if (msg.code === 'share') {
          this.fatal = tr('shareExpired');
          return this.done('share link');
        }
        return this.done(msg.message || 'server error');
    }
  }

  private async answer(offerSdp: string) {
    const { video } = this.ctl.view;
    // The toolbar's choice, the automatic route, or ?relay=1: force the TURN relay.
    // Without one (the server offers none, e.g. the desktop's plan has no relay)
    // that could never connect, so go direct instead.
    if (this.ctl.relayOnly && !this.hasRelay) console.info('route: no relay is offered for this desktop; connecting directly');
    const relayOnly = this.ctl.relayOnly && this.hasRelay;
    this.relayInfo = this.relay ? await this.relay : null;
    if (this.closed) return;
    const pc = (this.pc = new RTCPeerConnection({
      iceServers: this.relayInfo?.servers ?? this.iceServers,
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
      this.latency?.stop();
      this.latency = new LatencyMeter(video);
      this.latency.start();
      window.rdeskBench = {
        owner: this,
        snapshot: (windowMs = 5000) => (this.bench ? { ...this.bench, latency: this.latency?.summary(windowMs) ?? null } : null),
        reset: () => this.latency?.reset(),
      };
    };
    pc.ondatachannel = (e) => {
      channels[e.channel.label] = e.channel;
      // Why the channels died, when they do: on lossy links the agent
      // sometimes sees the association lost, and this says which side gave up.
      e.channel.onerror = (ev) => {
        const err = (ev as RTCErrorEvent).error;
        console.warn(`data channel ${e.channel.label}: ${err?.errorDetail ?? 'error'} (sctp cause ${err?.sctpCauseCode ?? '-'}) ${err?.message ?? ''}`);
      };
      if (e.channel.label === 'input') {
        // The agent ended the session (it can't always say so through the server).
        e.channel.onclose = () => this.done('the remote desktop ended the session');
        e.channel.onmessage = (m) => this.onAgentMessage(JSON.parse(m.data));
        // Fit the remote screen to this window as soon as the agent can hear
        // it: the video's first frame often arrives before this channel opens.
        if (e.channel.readyState === 'open') this.maybeFit(false);
        else e.channel.addEventListener('open', () => this.maybeFit(false), { once: true });
      } else if (e.channel.label === 'file') {
        this.files = attachFiles(e.channel, this.ctl.transfers);
      } else if (e.channel.label === 'mouse') {
        // RTT probe for the agent's bitrate control: echo immediately.
        e.channel.onmessage = (m) => {
          const msg = JSON.parse(m.data);
          // `at`: when it got here on this page's clock, so the agent can
          // match its clock to ours (frame capture times, latency.ts).
          if (msg.t === 'ping' && e.channel.readyState === 'open')
            e.channel.send(JSON.stringify({ t: 'pong', ts: msg.ts, at: Math.round(performance.now() * 1000) / 1000 }));
          // Where someone else's pointer is: whoever controls the desktop
          // ('pointer'; older agents send only theirs, unnumbered), or watches.
          else if (msg.t === 'pointer' || msg.t === 'peer')
            this.ctl.pointers.move(typeof msg.c === 'number' ? msg.c : null, Number(msg.x), Number(msg.y));
        };
      }
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send({ type: 'ice', candidate: e.candidate.candidate, sdpMLineIndex: e.candidate.sdpMLineIndex ?? 0 });
    };
    // A path that never comes up (an unreachable relay gathers no candidates,
    // so the connection never even fails): give up and start over.
    const connectTimer = setTimeout(() => {
      if (pc.connectionState === 'connected') return;
      this.noPath = true;
      this.done(relayOnly ? 'the relay did not answer' : 'network path timed out');
    }, CONNECT_TIMEOUT_MS);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') clearTimeout(connectTimer);
      if (pc.connectionState === 'connected') this.ctl.connected();
      else if (pc.connectionState === 'failed') {
        this.noPath = !this.wasConnected; // a path that worked and dropped is worth retrying
        this.done('network path failed (is a TURN relay configured?)');
      }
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
      this.caps = {
        text: msg.text === true,
        audio: msg.audio === true,
        view: msg.view === true,
        encoder: typeof msg.encoder === 'string' ? msg.encoder : '',
      };
      this.features();
      this.applySound();
      this.applyView();
    } else if (msg.t === 'cursor') {
      this.ctl.cursor.set(msg);
    } else if (msg.t === 'room' && Array.isArray(msg.people)) {
      const people: string[] = msg.people.map(String);
      this.ctl.setRoom({
        people,
        colors: people.map((_, i) => (Array.isArray(msg.colors) && typeof msg.colors[i] === 'number' ? msg.colors[i] : i)),
        me: Number(msg.me),
        holder: typeof msg.holder === 'number' ? msg.holder : null,
      });
    } else if (msg.t === 'busy') {
      this.ctl.view.onBusy?.(String(msg.holder ?? ''));
    } else if (msg.t === 'clock') {
      this.latency?.setClock(msg);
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

  /** The remote screen size that fits this window, or null if fitting is off here. */
  private wantedSize(): { w: number; h: number } | null {
    try {
      if (localStorage.getItem('rdesk.autofit') === '0') return null;
    } catch {
      // storage blocked: default on
    }
    // Round down: a remote screen larger than the window would be scaled down a bit.
    const { scale } = this.ctl.prefs;
    return { w: Math.floor((window.innerWidth * scale) / 8) * 8, h: Math.floor((window.innerHeight * scale) / 8) * 8 };
  }

  /** Ask the agent to match the remote screen to this window (once per session). */
  maybeFit(force: boolean) {
    const dc = this.channels.input;
    if (!dc || dc.readyState !== 'open') return;
    const { video } = this.ctl.view;
    const want = this.wantedSize();
    if (!want) return;
    const { w, h } = want;
    const off = Math.abs(video.videoWidth - w) > 32 || Math.abs(video.videoHeight - h) > 32;
    if (force || (off && !this.ctl.resizedThisSession)) {
      this.ctl.resizedThisSession = true;
      // `manual`: asked for with the fit button. With others watching, the
      // agent resizes only for that, not for a window resize.
      dc.send(JSON.stringify({ t: 'resize', w, h, manual: force }));
    }
  }

  /** Figures a bench script reads through `window.rdeskBench`, overlay or not. */
  private collectBench(report: RTCStatsReport, rttMs: number | null) {
    report.forEach((r) => {
      if (r.type !== 'inbound-rtp' || r.kind !== 'video') return;
      const now = performance.now();
      const prev = this.benchBytes;
      this.benchBytes = { bytes: r.bytesReceived, at: now };
      const { video } = this.ctl.view;
      this.bench = {
        width: video.videoWidth,
        height: video.videoHeight,
        codec: report.get(r.codecId)?.mimeType ?? null,
        encoder: this.caps.encoder ?? null,
        route: this.onRelay ? 'relay' : 'direct',
        rttMs,
        fps: r.framesPerSecond ?? 0,
        kbps: prev && now > prev.at ? Math.round(((r.bytesReceived - prev.bytes) * 8) / (now - prev.at)) : null,
        packetsLost: r.packetsLost ?? 0,
        nack: r.nackCount ?? 0,
        pli: r.pliCount ?? 0,
        freezes: r.freezeCount ?? 0,
        targetKbps: this.rate?.kbps ?? null,
        agentLossPct: this.rate?.loss ?? null,
      };
    });
  }

  private async updateStats() {
    if (!this.pc) return;
    const report = await this.pc.getStats();
    this.path.report(report);
    let rttMs: number | null = null;
    report.forEach((r) => {
      if (r.type !== 'candidate-pair' || !r.nominated || r.state !== 'succeeded') return;
      if (r.currentRoundTripTime != null) rttMs = Math.round(r.currentRoundTripTime * 1000);
      this.onRelay = report.get(r.localCandidateId)?.candidateType === 'relay';
    });
    this.ctl.view.onRtt?.(rttMs);
    this.collectBench(report, rttMs);
    if (this.rate) {
      // Loss over the last few reports, so one bad second doesn't flash red.
      this.lossWindow = [...this.lossWindow.slice(-4), this.rate.loss];
      const loss = this.lossWindow.reduce((a, b) => a + b, 0) / this.lossWindow.length;
      this.ctl.view.onQuality?.(judge(rttMs ?? this.rate.rttMs ?? null, loss));
      if (this.lossWindow.length >= 5) this.ctl.checkRoute(this.onRelay, loss, rttMs ?? this.rate.rttMs ?? null, this.hasRelay);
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
        // The relay by its name, never its address: the one this candidate
        // came from (its TURN url), else the nearest as measured.
        const host = local?.url ? relayHost(local.url) : this.relayInfo?.host;
        const name = host ? this.relayNames[host] : undefined;
        const measured = this.relayInfo?.host && this.relayInfo.host === host && this.relayInfo.rttMs != null ? `, ${this.relayInfo.rttMs} ms` : '';
        const relay = name ? ` ${name}${measured}` : '';
        const auto = this.ctl.prefs.route === 'auto' && this.ctl.autoRelay === 'trying' ? ', trying' : this.ctl.autoRelay === 'on' ? ', auto' : '';
        if (local) path = local.candidateType === 'relay' ? `  via relay (${local.relayProtocol ?? '?'}${relay}${auto})` : `  direct (${local.protocol})`;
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
        codec = (report.get(r.codecId)?.mimeType ?? '-') + (this.caps.encoder ? ` (${this.caps.encoder})` : '');
        // Loss repair: FEC packets received / used, retransmission (NACK) and
        // keyframe (PLI) requests, and picture freezes (still-screen pauses count too).
        repair = `\nfec ${r.fecPacketsReceived ?? '-'} (${r.fecPacketsDiscarded ?? 0} unused)  nack ${r.nackCount ?? '-'}  pli ${r.pliCount ?? '-'}  freezes ${r.freezeCount ?? '-'}`;
      }
    });
    const lat = this.latency?.summary();
    const latency = lat ? `\nlatency ${lat.p50} ms (p95 ${lat.p95})  = net ${lat.net} + decode ${lat.decode} + display ${lat.display}` : '';
    const r = this.rate;
    const target = r ? `\ntarget ${r.kbps} kbps${r.fast ? ' (LAN)' : r.boost ? ' (more: the path has room)' : ''}  queue ${r.queueMs ?? '-'} ms\nagent rtt ${r.rttMs ?? '-'} ms  loss ${r.loss}%` : '';
    this.ctl.view.onStats(`${video.videoWidth}x${video.videoHeight}  ${codec}${path}\nrtt ${rtt}  fps ${fps}\n${kbps} kbps  lost ${lost}\njitter buf ${jitter}${latency}${repair}${audio}${target}`);
  }
}
