// Local rendering of the remote cursor. The agent leaves the pointer out of the
// video and sends its shape instead; we show that shape as the CSS cursor, so
// it moves with the local mouse at zero latency. Touch users (who drive a
// virtual trackpad cursor) get an overlay image positioned in remote pixels.
// So does a browser watching while another controls the desktop: the overlay
// shows where that one's pointer is, and the local pointer is a plain arrow.

export interface CursorMsg {
  id: number;
  w: number;
  h: number;
  hx: number;
  hy: number;
  rgba: string;
}

export interface RemoteCursor {
  set(msg: CursorMsg): void;
  touchMove(x: number, y: number): void;
  mouseMove(): void;
  /** Show someone else's pointer (they control the desktop), or stop. */
  follow(on: boolean): void;
  /** Their pointer moved to remote pixel (x, y). */
  followTo(x: number, y: number): void;
  dispose(): void;
}

export function createRemoteCursor(video: HTMLVideoElement, overlayImg: HTMLImageElement): RemoteCursor {
  let shape: { id: number; w: number; h: number; hx: number; hy: number; canvas: HTMLCanvasElement } | null = null;
  const urls = new Map<string, string>(); // `${id}@${scale}` -> data URL
  let touchPos: { x: number; y: number } | null = null;
  let following = false;
  let followPos: { x: number; y: number } | null = null;

  const displayScale = () => {
    const r = video.getBoundingClientRect();
    if (!video.videoWidth || !video.videoHeight) return 1;
    return Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  };

  function render() {
    if (!shape) return;
    // Quantize so window resizes don't churn through dozens of images.
    const scale = Math.max(0.25, Math.round(displayScale() * 4) / 4);
    const key = `${shape.id}@${scale}`;
    let url = urls.get(key);
    if (!url) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(shape.w * scale));
      c.height = Math.max(1, Math.round(shape.h * scale));
      const g = c.getContext('2d')!;
      g.imageSmoothingEnabled = scale < 1;
      g.drawImage(shape.canvas, 0, 0, c.width, c.height);
      url = c.toDataURL('image/png');
      if (urls.size > 64) urls.clear();
      urls.set(key, url);
    }
    const hx = Math.round(shape.hx * scale);
    const hy = Math.round(shape.hy * scale);
    video.style.cursor = following ? 'default' : `url(${url}) ${hx} ${hy}, default`;
    overlayImg.src = url;
    overlayImg.style.marginLeft = `${-hx}px`;
    overlayImg.style.marginTop = `${-hy}px`;
    placeOverlay();
  }

  function placeOverlay() {
    const pos = following ? followPos : touchPos;
    if (!pos || !video.videoWidth) {
      if (following) overlayImg.hidden = true;
      return;
    }
    const r = video.getBoundingClientRect();
    const s = displayScale();
    const ox = r.left + (r.width - video.videoWidth * s) / 2;
    const oy = r.top + (r.height - video.videoHeight * s) / 2;
    overlayImg.style.left = `${ox + pos.x * s}px`;
    overlayImg.style.top = `${oy + pos.y * s}px`;
    overlayImg.hidden = false;
  }

  window.addEventListener('resize', render);
  video.addEventListener('resize', render); // video dimensions changed

  return {
    /** Agent message {t:'cursor', id, w, h, hx, hy, rgba(base64)}. */
    set(msg) {
      if (shape?.id === msg.id) return;
      const bytes = Uint8ClampedArray.from(atob(msg.rgba), (ch) => ch.charCodeAt(0));
      if (bytes.length !== msg.w * msg.h * 4) return;
      const canvas = document.createElement('canvas');
      canvas.width = msg.w;
      canvas.height = msg.h;
      canvas.getContext('2d')!.putImageData(new ImageData(bytes, msg.w, msg.h), 0, 0);
      shape = { id: msg.id, w: msg.w, h: msg.h, hx: msg.hx, hy: msg.hy, canvas };
      render();
    },
    /** Touch trackpad moved the virtual cursor to remote pixel (x, y). */
    touchMove(x, y) {
      touchPos = { x, y };
      placeOverlay();
    },
    /** A real mouse is in use: rely on the CSS cursor. */
    mouseMove() {
      if (touchPos) {
        touchPos = null;
        if (!following) overlayImg.hidden = true;
      }
    },
    follow(on) {
      if (on === following) return;
      following = on;
      followPos = null;
      overlayImg.hidden = true;
      if (!on && video.style.cursor === 'default') video.style.cursor = '';
      render();
      placeOverlay();
    },
    followTo(x, y) {
      if (!following) return;
      followPos = { x, y };
      placeOverlay();
    },
    dispose() {
      window.removeEventListener('resize', render);
      video.removeEventListener('resize', render);
    },
  };
}
