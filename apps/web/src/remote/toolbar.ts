// Draggable toolbar. Drag the grip to move it out of the way; the position is
// remembered per device (localStorage). Double-click the grip to reset.

const KEY = 'rdesk.toolbarPos';

type Pos = { fx: number; fy: number };

export function makeDraggable(bar: HTMLElement, grip: HTMLElement): () => void {
  // Saved as fractions of the free space (viewport minus toolbar), so the
  // toolbar stays in the same relative spot when the window size changes.
  let pos = load();

  function place() {
    if (!pos) {
      bar.style.left = bar.style.top = '';
      bar.classList.remove('moved');
      return;
    }
    const freeW = Math.max(0, innerWidth - bar.offsetWidth);
    const freeH = Math.max(0, innerHeight - bar.offsetHeight);
    bar.classList.add('moved');
    bar.style.left = `${Math.round(pos.fx * freeW)}px`;
    bar.style.top = `${Math.round(pos.fy * freeH)}px`;
  }

  function toFractions(x: number, y: number): Pos {
    const freeW = Math.max(1, innerWidth - bar.offsetWidth);
    const freeH = Math.max(1, innerHeight - bar.offsetHeight);
    return { fx: clamp(x / freeW), fy: clamp(y / freeH) };
  }

  let drag: { id: number; dx: number; dy: number } | null = null;
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const r = bar.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    grip.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
  };
  const move = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    e.stopPropagation();
    pos = toFractions(e.clientX - drag.dx, e.clientY - drag.dy);
    place();
  };
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    bar.classList.remove('dragging');
    save(pos);
  };
  const reset = (e: MouseEvent) => {
    e.stopPropagation();
    pos = null;
    save(null);
    place();
  };
  grip.addEventListener('pointerdown', down);
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('dblclick', reset);
  window.addEventListener('resize', place);
  // The toolbar has no size while hidden; place it once it's shown.
  const observer = new MutationObserver(place);
  observer.observe(bar, { attributes: true, attributeFilter: ['hidden'] });
  place();

  return () => {
    window.removeEventListener('resize', place);
    observer.disconnect();
  };
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

function load(): Pos | null {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (p && Number.isFinite(p.fx) && Number.isFinite(p.fy)) return { fx: clamp(p.fx), fy: clamp(p.fy) };
  } catch {
    // unreadable: default position
  }
  return null;
}

function save(p: Pos | null) {
  try {
    if (p) localStorage.setItem(KEY, JSON.stringify(p));
    else localStorage.removeItem(KEY);
  } catch {
    // storage blocked: position isn't remembered
  }
}
