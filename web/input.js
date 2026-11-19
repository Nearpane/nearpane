// Captures keyboard, mouse, wheel and touch on the <video> and sends them to
// the agent. Mouse motion goes on the unreliable "mouse" channel (a stale move
// is worthless); everything else on the reliable "input" channel.

export function attachInput(video, channels, remoteCursor) {
  const send = (ch, msg) => {
    const dc = channels[ch];
    if (dc && dc.readyState === 'open') dc.send(JSON.stringify(msg));
  };

  /** Map a client point to remote screen pixels, accounting for letterboxing. */
  function toRemote(clientX, clientY) {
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
  let pendingMove = null;
  let rafQueued = false;
  const flushMove = () => {
    rafQueued = false;
    if (pendingMove) send('mouse', { t: 'mm', ...pendingMove });
    pendingMove = null;
  };
  const queueMove = (e) => {
    const p = toRemote(e.clientX, e.clientY);
    if (!p) return;
    pendingMove = p;
    if (!rafQueued) {
      rafQueued = true;
      requestAnimationFrame(flushMove);
    }
  };

  const onPointerMove = (e) => {
    if (e.pointerType === 'touch') return; // touch handled as trackpad below
    remoteCursor?.mouseMove();
    queueMove(e);
  };
  const onPointerDown = (e) => {
    video.focus();
    if (e.pointerType === 'touch') return;
    e.preventDefault();
    video.setPointerCapture(e.pointerId);
    flushMove();
    const p = toRemote(e.clientX, e.clientY);
    if (p) send('input', { t: 'mm', ...p }); // reliable: click must land where shown
    send('input', { t: 'md', b: e.button });
  };
  const onPointerUp = (e) => {
    if (e.pointerType === 'touch') return;
    e.preventDefault();
    send('input', { t: 'mu', b: e.button });
  };

  // Wheel: accumulate pixel deltas into notches.
  let wheelX = 0;
  let wheelY = 0;
  const onWheel = (e) => {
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

  // Keyboard: send physical key codes; the agent maps them to X keycodes.
  const down = new Set();
  const onKeyDown = (e) => {
    if (e.ctrlKey && e.altKey && e.shiftKey && e.code === 'KeyS') return; // stats toggle
    if (e.isComposing) return;
    e.preventDefault();
    if (e.repeat && down.has(e.code)) {
      // Let the remote X server do auto-repeat; still forward repeats for
      // keys we never saw go down (focus changes).
      return;
    }
    down.add(e.code);
    send('input', { t: 'kd', code: e.code });
  };
  const onKeyUp = (e) => {
    e.preventDefault();
    down.delete(e.code);
    send('input', { t: 'ku', code: e.code });
  };
  const releaseAll = () => {
    down.clear();
    send('input', { t: 'reset' });
  };

  // Clipboard browser -> remote: on paste, and when the window regains focus.
  const pushClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) send('input', { t: 'clip', text });
    } catch {
      /* permission denied or unsupported: paste event path still works */
    }
  };
  const onPaste = (e) => {
    const text = e.clipboardData?.getData('text/plain');
    if (text) send('input', { t: 'clip', text });
  };

  // Touch as a trackpad: one finger moves, tap clicks, two-finger drag scrolls.
  let touch = null;
  const onTouchStart = (e) => {
    e.preventDefault();
    const t = e.touches[0];
    touch = { x: t.clientX, y: t.clientY, startX: t.clientX, startY: t.clientY, n: e.touches.length, t0: performance.now(), px: null };
  };
  let cursor = { x: 0, y: 0 };
  const onTouchMove = (e) => {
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
  const onTouchEnd = (e) => {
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

  video.tabIndex = 0;
  video.addEventListener('pointermove', onPointerMove);
  video.addEventListener('pointerdown', onPointerDown);
  video.addEventListener('pointerup', onPointerUp);
  video.addEventListener('contextmenu', (e) => e.preventDefault());
  video.addEventListener('wheel', onWheel, { passive: false });
  video.addEventListener('touchstart', onTouchStart, { passive: false });
  video.addEventListener('touchmove', onTouchMove, { passive: false });
  video.addEventListener('touchend', onTouchEnd, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('paste', onPaste);
  window.addEventListener('blur', releaseAll);
  window.addEventListener('focus', pushClipboard);

  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('paste', onPaste);
    window.removeEventListener('blur', releaseAll);
    window.removeEventListener('focus', pushClipboard);
  };
}
