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
  function toRemote(clientX: number, clientY: number, rect?: DOMRect) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const r = rect ?? video.getBoundingClientRect();
    const scale = Math.min(r.width / vw, r.height / vh);
    const ox = r.left + (r.width - vw * scale) / 2;
    const oy = r.top + (r.height - vh * scale) / 2;
    const x = Math.round((clientX - ox) / scale);
    const y = Math.round((clientY - oy) / scale);
    return { x: Math.min(Math.max(x, 0), vw - 1), y: Math.min(Math.max(y, 0), vh - 1) };
  }

  // Pointer moves go out as soon as they arrive, at most one per MOVE_GAP_MS
  // (the latest wins; the rest wait on a timer). Waiting for the next
  // animation frame, as this used to, held each move up to a frame (~16 ms).
  // Where the browser has `pointerrawupdate` (Chromium), moves are taken from
  // it: it fires as the OS reports them, while `pointermove` is held to the
  // next frame too. While a button is down (a drag, a stroke in a drawing
  // app) every point counts, so all of them go, unthrottled.
  const MOVE_GAP_MS = 4;
  const rawMoves = 'onpointerrawupdate' in window;
  const moveEvent = rawMoves ? 'pointerrawupdate' : 'pointermove';
  let pendingMove: { x: number; y: number } | null = null;
  let lastMove: { x: number; y: number } | null = null;
  let lastMoveAt = 0;
  let moveTimer: ReturnType<typeof setTimeout> | null = null;
  const sendMove = (p: { x: number; y: number }) => {
    if (lastMove && lastMove.x === p.x && lastMove.y === p.y) return;
    send('mouse', { t: 'mm', ...p });
    lastMove = p;
    lastMoveAt = performance.now();
  };
  const flushMove = () => {
    if (moveTimer) clearTimeout(moveTimer);
    moveTimer = null;
    if (pendingMove) sendMove(pendingMove);
    pendingMove = null;
  };
  // Chrome on macOS in fullscreen: a press near the top of the screen (where
  // the menu bar would slide in) is followed 2-3 ms later by one move with y
  // off by several hundred pixels (19 -> 804), then the real position again.
  // Sent, it turns the click into a drag down the screen and back, and the
  // remote never sees a click. Moves that soon after a press that land far
  // from it are that glitch, not the hand: drop them.
  const GLITCH_MS = 20;
  const GLITCH_PX = 120;
  let press: { x: number; y: number; at: number } | null = null;
  const glitch = (c: { clientX: number; clientY: number }) =>
    !!press && performance.now() - press.at < GLITCH_MS && Math.hypot(c.clientX - press.x, c.clientY - press.y) > GLITCH_PX;

  const queueMove = (e: PointerEvent) => {
    if (e.buttons) {
      const rect = video.getBoundingClientRect();
      const points = e.getCoalescedEvents?.() ?? [];
      for (const c of points.length ? points : [e]) {
        if (glitch(c)) continue;
        const p = toRemote(c.clientX, c.clientY, rect);
        if (p) sendMove(p);
      }
      pendingMove = null;
      return;
    }
    const p = toRemote(e.clientX, e.clientY);
    if (!p) return;
    pendingMove = p;
    const wait = lastMoveAt + MOVE_GAP_MS - performance.now();
    if (wait <= 0) flushMove();
    else moveTimer ??= setTimeout(flushMove, wait);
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
    press = { x: e.clientX, y: e.clientY, at: performance.now() };
    const p = toRemote(e.clientX, e.clientY);
    if (p) send('input', { t: 'mm', ...p }); // reliable: click must land where shown
    send('input', { t: 'md', b: e.button });
  };
  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    e.preventDefault();
    press = null;
    // Release where the pointer is, reliably: the last move went on the
    // unreliable channel and may have been lost, or been a glitch (above).
    const p = toRemote(e.clientX, e.clientY);
    if (p && (!lastMove || lastMove.x !== p.x || lastMove.y !== p.y)) {
      send('input', { t: 'mm', ...p });
      lastMove = p;
    }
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
    // Chrome on a Mac sends CapsLock's keydown when it turns on and its keyup
    // when it turns off: each one is a whole press on the remote.
    if (macKeys && e.code === 'CapsLock') {
      sendKey('kd', e.code);
      sendKey('ku', e.code);
      return;
    }
    if (e.repeat && down.has(e.code)) {
      // Let the remote do auto-repeat; still forward repeats for keys we
      // never saw go down (focus changes).
      return;
    }
    down.add(e.code);
    sendKey('kd', e.code);
  };
  const keyUp = (code: string) => {
    if (code === 'KeyV') {
      if (pasteBusy) {
        // Still uploading a pasted image: release V after it's pressed.
        heldKeyUp = true;
        down.delete(code);
        return;
      }
      releasePaste(); // released before the paste event came
    }
    down.delete(code);
    sendKey('ku', code);
  };
  const MODIFIERS = /^(Shift|Control|Alt|Meta)(Left|Right)$/;
  const onKeyUp = (e: KeyboardEvent) => {
    e.preventDefault();
    if (macKeys && e.code === 'CapsLock') {
      sendKey('kd', e.code);
      sendKey('ku', e.code);
      return;
    }
    // While Command is held, a Mac sends no keyup for the other keys (Cmd+C,
    // Cmd+←): release them with it, before it, or they stay down on the
    // remote and auto-repeat.
    if (macKeys && (e.code === 'MetaLeft' || e.code === 'MetaRight')) {
      for (const code of [...down]) if (!MODIFIERS.test(code)) keyUp(code);
    }
    keyUp(e.code);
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

  // Touch as a trackpad:
  //   one finger      moves the pointer; a quick tap clicks (twice: double-click)
  //   press and hold  then move: drags (left button held until you lift)
  //   two fingers     drag scrolls; a quick tap right-clicks; pinch zooms
  //                   this view (the remote screen stays the same), and
  //                   while zoomed the view follows the pointer
  const LONG_PRESS_MS = 450;
  const TAP_MS = 250;
  const SLOP = 8;
  type Gesture = 'none' | 'move' | 'drag' | 'scroll' | 'pinch';
  let touch: {
    x: number;
    y: number;
    startX: number;
    startY: number;
    fingers: number;
    t0: number;
    mode: Gesture;
    dist0: number;
    zoom0: number;
    hold?: ReturnType<typeof setTimeout>;
  } | null = null;
  let cursor = { x: 0, y: 0 };
  const zoom = { z: 1, tx: 0, ty: 0 };

  const applyZoom = () => {
    const w = video.offsetWidth;
    const h = video.offsetHeight;
    zoom.z = Math.min(Math.max(zoom.z, 1), 5);
    // Keep the screen filling the view: no empty margins while zoomed.
    zoom.tx = Math.min(0, Math.max(zoom.tx, w * (1 - zoom.z)));
    zoom.ty = Math.min(0, Math.max(zoom.ty, h * (1 - zoom.z)));
    if (zoom.z === 1) zoom.tx = zoom.ty = 0;
    video.style.transformOrigin = '0 0';
    video.style.transform = zoom.z === 1 ? '' : `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.z})`;
  };
  /** Zoom to `z` keeping the point (cx, cy) of the view where it is. */
  const zoomAt = (z: number, cx: number, cy: number) => {
    const r = video.getBoundingClientRect();
    const ox = r.left - zoom.tx; // the untransformed element's corner
    const oy = r.top - zoom.ty;
    const px = (cx - ox - zoom.tx) / zoom.z; // that point in element pixels
    const py = (cy - oy - zoom.ty) / zoom.z;
    zoom.z = Math.min(Math.max(z, 1), 5);
    zoom.tx = cx - ox - px * zoom.z;
    zoom.ty = cy - oy - py * zoom.z;
    applyZoom();
  };
  /** While zoomed, pan so the remote pointer stays in view. */
  const followCursor = () => {
    if (zoom.z === 1) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;
    const w = video.offsetWidth;
    const h = video.offsetHeight;
    const fit = Math.min(w / vw, h / vh);
    // The pointer in element pixels (the picture is letterboxed in the element).
    const ex = (w - vw * fit) / 2 + cursor.x * fit;
    const ey = (h - vh * fit) / 2 + cursor.y * fit;
    const sx = zoom.tx + ex * zoom.z; // ... and in view pixels
    const sy = zoom.ty + ey * zoom.z;
    const mx = w * 0.15;
    const my = h * 0.15;
    if (sx < mx) zoom.tx += mx - sx;
    else if (sx > w - mx) zoom.tx -= sx - (w - mx);
    if (sy < my) zoom.ty += my - sy;
    else if (sy > h - my) zoom.ty -= sy - (h - my);
    applyZoom();
  };
  const resetZoom = () => {
    zoom.z = 1;
    applyZoom();
  };
  window.addEventListener('resize', resetZoom);

  const spread = (e: TouchEvent) => {
    const [a, b] = [e.touches[0], e.touches[1]];
    return { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
  };

  const onTouchStart = (e: TouchEvent) => {
    e.preventDefault();
    if (touch && e.touches.length >= 2) {
      // A second finger joined: two-finger gesture from here.
      clearTimeout(touch.hold);
      const s = spread(e);
      touch.fingers = Math.max(touch.fingers, e.touches.length);
      touch.x = s.x;
      touch.y = s.y;
      touch.startX = s.x;
      touch.startY = s.y;
      touch.dist0 = s.dist;
      touch.zoom0 = zoom.z;
      return;
    }
    const t = e.touches[0];
    touch = { x: t.clientX, y: t.clientY, startX: t.clientX, startY: t.clientY, fingers: e.touches.length, t0: performance.now(), mode: 'none', dist0: 0, zoom0: zoom.z };
    const started = touch;
    touch.hold = setTimeout(() => {
      // Held still: press the button; moving now drags.
      if (touch !== started || started.mode !== 'none' || started.fingers > 1) return;
      started.mode = 'drag';
      send('input', { t: 'md', b: 0 });
      navigator.vibrate?.(15);
    }, LONG_PRESS_MS);
  };
  const onTouchMove = (e: TouchEvent) => {
    e.preventDefault();
    if (!touch) return;
    if (e.touches.length >= 2) {
      const s = spread(e);
      if (touch.mode === 'none' || touch.mode === 'move') {
        // Decide once: fingers spreading or pinching is a zoom, moving together a scroll.
        if (Math.abs(s.dist - touch.dist0) > 24) touch.mode = 'pinch';
        else if (Math.hypot(s.x - touch.startX, s.y - touch.startY) > SLOP) touch.mode = 'scroll';
      }
      if (touch.mode === 'pinch') {
        zoomAt((touch.zoom0 * s.dist) / Math.max(touch.dist0, 1), s.x, s.y);
        remoteCursor?.touchMove(cursor.x, cursor.y);
      } else if (touch.mode === 'scroll') {
        wheelY -= (s.y - touch.y) * 3;
        wheelX -= (s.x - touch.x) * 3;
        onWheel({ preventDefault() {}, deltaMode: 0, deltaX: 0, deltaY: 0 });
      }
      touch.x = s.x;
      touch.y = s.y;
      return;
    }
    if (touch.fingers > 1) return; // one finger left of a two-finger gesture
    const t = e.touches[0];
    const dx = t.clientX - touch.x;
    const dy = t.clientY - touch.y;
    touch.x = t.clientX;
    touch.y = t.clientY;
    if (touch.mode === 'none') {
      if (Math.hypot(t.clientX - touch.startX, t.clientY - touch.startY) < SLOP) return;
      touch.mode = 'move';
      clearTimeout(touch.hold);
    }
    const vw = video.videoWidth || 1;
    const r = video.getBoundingClientRect();
    const speed = (vw / r.width) * 1.5;
    cursor = {
      x: Math.min(Math.max(cursor.x + dx * speed, 0), vw - 1),
      y: Math.min(Math.max(cursor.y + dy * speed, 0), (video.videoHeight || 1) - 1),
    };
    // Drags must arrive in order with the button: the reliable channel.
    send(touch.mode === 'drag' ? 'input' : 'mouse', { t: 'mm', x: Math.round(cursor.x), y: Math.round(cursor.y) });
    followCursor();
    remoteCursor?.touchMove(cursor.x, cursor.y);
  };
  const onTouchEnd = (e: TouchEvent) => {
    e.preventDefault();
    if (!touch || e.touches.length > 0) return; // wait for the last finger
    clearTimeout(touch.hold);
    if (touch.mode === 'drag') {
      send('input', { t: 'mu', b: 0 });
    } else if ((touch.mode === 'none' || touch.mode === 'move') && performance.now() - touch.t0 < TAP_MS) {
      const moved = Math.hypot(touch.x - touch.startX, touch.y - touch.startY);
      if (moved < SLOP) {
        const b = touch.fingers >= 2 ? 2 : 0;
        send('input', { t: 'md', b });
        send('input', { t: 'mu', b });
      }
    }
    touch = null;
  };
  const noMenu = (e: Event) => e.preventDefault();

  video.tabIndex = 0;
  const active = { passive: false } as const;
  video.addEventListener(moveEvent, onPointerMove as EventListener);
  video.addEventListener('pointerdown', onPointerDown);
  video.addEventListener('pointerup', onPointerUp);
  video.addEventListener('contextmenu', noMenu);
  video.addEventListener('wheel', onWheel, active);
  video.addEventListener('touchstart', onTouchStart, active);
  video.addEventListener('touchmove', onTouchMove, active);
  video.addEventListener('touchend', onTouchEnd, active);
  video.addEventListener('touchcancel', onTouchEnd, active);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('paste', onPaste);
  window.addEventListener('blur', releaseAll);
  window.addEventListener('focus', pushClipboard);

  return () => {
    video.removeEventListener(moveEvent, onPointerMove as EventListener);
    if (moveTimer) clearTimeout(moveTimer);
    video.removeEventListener('pointerdown', onPointerDown);
    video.removeEventListener('pointerup', onPointerUp);
    video.removeEventListener('contextmenu', noMenu);
    video.removeEventListener('wheel', onWheel);
    video.removeEventListener('touchstart', onTouchStart);
    video.removeEventListener('touchmove', onTouchMove);
    video.removeEventListener('touchend', onTouchEnd);
    video.removeEventListener('touchcancel', onTouchEnd);
    window.removeEventListener('resize', resetZoom);
    resetZoom();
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
