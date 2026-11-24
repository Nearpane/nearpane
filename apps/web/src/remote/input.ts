// Captures keyboard, mouse, wheel and touch on the <video> and sends them to
// the agent. Mouse motion goes on the unreliable "mouse" channel (a stale move
// is worthless); everything else on the reliable "input" channel.

import type { RemoteCursor } from './cursor';

export type Channels = Record<string, RTCDataChannel | undefined>;

interface Options {
  /** Remote clipboard text not yet written locally (don't overwrite it). */
  remoteClipPending?: () => boolean;
  /** Upload files and put them on the remote clipboard. */
  pasteFiles?: ((files: File[]) => Promise<void>) | null;
}

/** Start sending input; returns a function that stops it. */
export function attachInput(video: HTMLVideoElement, channels: Channels, remoteCursor: RemoteCursor | null, opts: Options = {}): () => void {
  const remoteClipPending = opts.remoteClipPending ?? (() => false);
  const pasteFiles = opts.pasteFiles ?? null;
  const send = (ch: string, msg: object) => {
    const dc = channels[ch];
    if (dc && dc.readyState === 'open') dc.send(JSON.stringify(msg));
  };

  /** Map a client point to remote screen pixels, accounting for letterboxing. */
  function toRemote(clientX: number, clientY: number) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const r = video.getBoundingClientRect();
    const scale = Math.min(r.width / vw, r.height / vh);
    const ox = r.left + (r.width - vw * scale) / 2;
    const oy = r.top + (r.height - vh * scale) / 2;
    const x = Math.round((clientX - ox) / scale);
    const y = Math.round((clientY - oy) / scale);
    return { x: Math.min(Math.max(x, 0), vw - 1), y: Math.min(Math.max(y, 0), vh - 1) };
  }

  // Coalesce pointer moves to one per animation frame.
  let pendingMove: { x: number; y: number } | null = null;
  let rafQueued = false;
  const flushMove = () => {
    rafQueued = false;
    if (pendingMove) send('mouse', { t: 'mm', ...pendingMove });
    pendingMove = null;
  };
  const queueMove = (e: PointerEvent) => {
    const p = toRemote(e.clientX, e.clientY);
    if (!p) return;
    pendingMove = p;
    if (!rafQueued) {
      rafQueued = true;
      requestAnimationFrame(flushMove);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return; // touch handled as trackpad below
    remoteCursor?.mouseMove();
    queueMove(e);
  };
  const onPointerDown = (e: PointerEvent) => {
    video.focus();
    if (e.pointerType === 'touch') return;
    e.preventDefault();
    video.setPointerCapture(e.pointerId);
    flushMove();
    const p = toRemote(e.clientX, e.clientY);
    if (p) send('input', { t: 'mm', ...p }); // reliable: click must land where shown
    send('input', { t: 'md', b: e.button });
  };
  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    e.preventDefault();
    send('input', { t: 'mu', b: e.button });
  };

  // Wheel: accumulate pixel deltas into notches.
  let wheelX = 0;
  let wheelY = 0;
  const onWheel = (e: Pick<WheelEvent, 'preventDefault' | 'deltaMode' | 'deltaX' | 'deltaY'>) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    wheelX += e.deltaX * unit;
    wheelY += e.deltaY * unit;
    const dx = Math.trunc(wheelX / 100);
    const dy = Math.trunc(wheelY / 100);
    if (dx || dy) {
      wheelX -= dx * 100;
      wheelY -= dy * 100;
      send('input', { t: 'wh', dx, dy });
    }
  };

  // Keyboard: send physical key codes; the agent maps them to native keys.
  //
  // Mac keyboards: Command does on the remote what Ctrl does there, so
  // Cmd+C / V / X / Z / A work the way a Mac user expects. Detected from the
  // platform; force with localStorage `rdesk.macKeys` = '1' or '0'.
  const macKeys = (() => {
    try {
      const forced = localStorage.getItem('rdesk.macKeys');
      if (forced === '1' || forced === '0') return forced === '1';
    } catch {
      // storage blocked: detect
    }
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    return /mac/i.test(nav.userAgentData?.platform ?? navigator.platform ?? '');
  })();
  const MAC_MAP: Record<string, string> = { MetaLeft: 'ControlLeft', MetaRight: 'ControlRight' };
  const remoteCode = (code: string) => (macKeys && MAC_MAP[code]) || code;
  const sendKey = (t: 'kd' | 'ku', code: string) => send('input', { t, code: remoteCode(code) });
  // The local paste shortcut (Cmd+V on a Mac, Ctrl+V elsewhere; with or
  // without Shift, for terminals).
  const isPaste = (e: KeyboardEvent) => e.code === 'KeyV' && !e.altKey && (macKeys ? e.metaKey : e.ctrlKey);

  // Paste: the V keydown is held back and the browser's default action is
  // left alone, so it fires a `paste` event carrying the local clipboard (no
  // permission prompt). onPaste sends that text to the remote clipboard and
  // then the V, in order on the same channel; the agent applies the text
  // before it injects the key. If no paste event comes (e.g. the clipboard
  // holds an image), V goes anyway and the remote pastes its own clipboard.
  let pasteTimer: ReturnType<typeof setTimeout> | null = null;
  const releasePaste = () => {
    if (pasteTimer === null) return;
    clearTimeout(pasteTimer);
    pasteTimer = null;
    sendKey('kd', 'KeyV');
  };

  let pasteBusy = false; // uploading a pasted image or files; V waits for it
  let heldKeyUp = false;
  const down = new Set<string>();
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey && e.altKey && e.shiftKey && e.code === 'KeyS') return; // stats toggle
    if (e.isComposing) return;
    if (isPaste(e) && !e.repeat) {
      down.add(e.code);
      if (pasteTimer !== null) clearTimeout(pasteTimer);
      pasteTimer = setTimeout(releasePaste, 150);
      return; // no preventDefault: let the paste event happen
    }
    e.preventDefault();
    if (e.repeat && down.has(e.code)) {
      // Let the remote do auto-repeat; still forward repeats for keys we
      // never saw go down (focus changes).
      return;
    }
    down.add(e.code);
    sendKey('kd', e.code);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    e.preventDefault();
    if (e.code === 'KeyV') {
      if (pasteBusy) {
        // Still uploading a pasted image: release V after it's pressed.
        heldKeyUp = true;
        down.delete(e.code);
        return;
      }
      releasePaste(); // released before the paste event came
    }
    down.delete(e.code);
    sendKey('ku', e.code);
  };
  const releaseAll = () => {
    down.clear();
    send('input', { t: 'reset' });
  };

  // Copied files (e.g. in Finder) win; then text over an image when the
  // clipboard has both (as on the agent).
  const onPaste = async (e: ClipboardEvent) => {
    e.preventDefault();
    const files = copiedFiles(e.clipboardData);
    const text = files.length ? '' : (e.clipboardData?.getData('text/plain') ?? '');
    const image = files.length || text ? null : [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (!image && !(files.length && pasteFiles)) {
      if (text) send('input', { t: 'clip', text });
      releasePaste();
      return;
    }
    const keyPending = pasteTimer !== null;
    if (pasteTimer !== null) clearTimeout(pasteTimer);
    pasteTimer = null;
    pasteBusy = keyPending;
    try {
      await (image ? sendImage(image) : pasteFiles!(files));
    } catch (err) {
      console.warn('paste failed:', err); // V still goes: the remote pastes its own clipboard
    }
    pasteBusy = false;
    if (keyPending) {
      sendKey('kd', 'KeyV');
      if (heldKeyUp) sendKey('ku', 'KeyV');
    }
    heldKeyUp = false;
  };

  // Images go to the agent as PNG in chunks on the ordered input channel,
  // pausing while the channel is backed up so input isn't stuck behind them.
  const IMAGE_CHUNK = 12 * 1024;
  const MAX_IMAGE_BYTES = 10 << 20;
  let imageId = 0;
  const sendImage = async (blob: Blob) => {
    const png = blob.type === 'image/png' ? blob : await toPng(blob);
    if (png.size > MAX_IMAGE_BYTES) throw new Error(`image too large (${Math.round(png.size / 1024)} KB)`);
    const bytes = new Uint8Array(await png.arrayBuffer());
    const id = ++imageId;
    const of = Math.ceil(bytes.length / IMAGE_CHUNK);
    for (let n = 0; n < of; n++) {
      const dc = channels.input;
      if (!dc || dc.readyState !== 'open') throw new Error('channel closed');
      while (dc.bufferedAmount > 1 << 20) await new Promise((r) => setTimeout(r, 10));
      const chunk = bytes.subarray(n * IMAGE_CHUNK, (n + 1) * IMAGE_CHUNK);
      dc.send(JSON.stringify({ t: 'clipimg', id, n, of, d: toBase64(chunk) }));
    }
  };

  // When the window regains focus, also sync the local clipboard, so pasting
  // with the remote's mouse menu gets it too. Only if reading was already
  // allowed: a permission prompt on every focus would be obnoxious.
  const pushClipboard = async () => {
    try {
      // Remote text still waiting to reach the local clipboard is newer;
      // pushing the stale local text would overwrite it on the remote.
      if (remoteClipPending()) return;
      const perm = await navigator.permissions?.query({ name: 'clipboard-read' as PermissionName });
      if (perm?.state !== 'granted' || remoteClipPending()) return;
      const text = await navigator.clipboard.readText();
      if (text) send('input', { t: 'clip', text });
    } catch {
      // unsupported: the paste shortcut still works
    }
  };

  // Touch as a trackpad: one finger moves, tap clicks, two-finger drag scrolls.
  let touch: { x: number; y: number; startX: number; startY: number; n: number; t0: number } | null = null;
  let cursor = { x: 0, y: 0 };
  const onTouchStart = (e: TouchEvent) => {
    e.preventDefault();
    const t = e.touches[0];
    touch = { x: t.clientX, y: t.clientY, startX: t.clientX, startY: t.clientY, n: e.touches.length, t0: performance.now() };
  };
  const onTouchMove = (e: TouchEvent) => {
    e.preventDefault();
    if (!touch) return;
    const t = e.touches[0];
    const dx = t.clientX - touch.x;
    const dy = t.clientY - touch.y;
    touch.x = t.clientX;
    touch.y = t.clientY;
    if (e.touches.length >= 2) {
      wheelY -= dy * 3;
      wheelX -= dx * 3;
      onWheel({ preventDefault() {}, deltaMode: 0, deltaX: 0, deltaY: 0 });
      return;
    }
    const vw = video.videoWidth || 1;
    const r = video.getBoundingClientRect();
    const speed = (vw / r.width) * 1.5;
    cursor = {
      x: Math.min(Math.max(cursor.x + dx * speed, 0), vw - 1),
      y: Math.min(Math.max(cursor.y + dy * speed, 0), (video.videoHeight || 1) - 1),
    };
    send('mouse', { t: 'mm', x: Math.round(cursor.x), y: Math.round(cursor.y) });
    remoteCursor?.touchMove(cursor.x, cursor.y);
  };
  const onTouchEnd = (e: TouchEvent) => {
    e.preventDefault();
    if (!touch) return;
    const moved = Math.hypot(touch.x - touch.startX, touch.y - touch.startY);
    if (moved < 8 && performance.now() - touch.t0 < 250) {
      const b = touch.n >= 2 ? 2 : 0;
      send('input', { t: 'md', b });
      send('input', { t: 'mu', b });
    }
    touch = null;
  };
  const noMenu = (e: Event) => e.preventDefault();

  video.tabIndex = 0;
  const active = { passive: false } as const;
  video.addEventListener('pointermove', onPointerMove);
  video.addEventListener('pointerdown', onPointerDown);
  video.addEventListener('pointerup', onPointerUp);
  video.addEventListener('contextmenu', noMenu);
  video.addEventListener('wheel', onWheel, active);
  video.addEventListener('touchstart', onTouchStart, active);
  video.addEventListener('touchmove', onTouchMove, active);
  video.addEventListener('touchend', onTouchEnd, active);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('paste', onPaste);
  window.addEventListener('blur', releaseAll);
  window.addEventListener('focus', pushClipboard);

  return () => {
    video.removeEventListener('pointermove', onPointerMove);
    video.removeEventListener('pointerdown', onPointerDown);
    video.removeEventListener('pointerup', onPointerUp);
    video.removeEventListener('contextmenu', noMenu);
    video.removeEventListener('wheel', onWheel);
    video.removeEventListener('touchstart', onTouchStart);
    video.removeEventListener('touchmove', onTouchMove);
    video.removeEventListener('touchend', onTouchEnd);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('paste', onPaste);
    window.removeEventListener('blur', releaseAll);
    window.removeEventListener('focus', pushClipboard);
  };
}

/** Files copied in a file manager, as opposed to image data (a screenshot or
 *  "Copy Image"), which browsers hand over as a lone file named image.png.
 *  Folders can't be sent and are left out. */
function copiedFiles(data: DataTransfer | null): File[] {
  const items = [...(data?.items ?? [])].filter((i) => i.kind === 'file');
  const files = items
    .filter((i) => !i.webkitGetAsEntry?.()?.isDirectory)
    .map((i) => i.getAsFile())
    .filter((f): f is File => !!f);
  if (files.length === 1 && files[0].type.startsWith('image/') && /^image\.\w+$/.test(files[0].name)) return [];
  return files;
}

/** Re-encode any browser-decodable image (JPEG, TIFF on Safari, ...) as PNG. */
async function toPng(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close();
  return await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png'),
  );
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
