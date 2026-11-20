// Draggable toolbar. Drag the grip to move it out of the way; the position is
// remembered per device (localStorage). Double-click the grip to reset.

const KEY = 'rdesk.toolbarPos';

export function makeDraggable(bar, grip) {
  // Saved as fractions of the free space (viewport minus toolbar), so the
  // toolbar stays in the same relative spot when the window size changes.
  let pos = load();

  function place() {
    if (!pos) {
      bar.style.left = bar.style.top = '';
      bar.classList.remove('moved');
      return;
    }
    const { x, y } = toPixels(pos);
    bar.classList.add('moved');
    bar.style.left = `${x}px`;
    bar.style.top = `${y}px`;
  }

  function toPixels(p) {
    const freeW = Math.max(0, innerWidth - bar.offsetWidth);
    const freeH = Math.max(0, innerHeight - bar.offsetHeight);
    return { x: Math.round(p.fx * freeW), y: Math.round(p.fy * freeH) };
  }

  function toFractions(x, y) {
    const freeW = Math.max(1, innerWidth - bar.offsetWidth);
    const freeH = Math.max(1, innerHeight - bar.offsetHeight);
    return { fx: clamp(x / freeW), fy: clamp(y / freeH) };
  }

  let drag = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const r = bar.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    grip.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    e.stopPropagation();
    pos = toFractions(e.clientX - drag.dx, e.clientY - drag.dy);
    place();
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    bar.classList.remove('dragging');
    save(pos);
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    pos = null;
    save(null);
    place();
  });

  window.addEventListener('resize', place);
  // The toolbar has no size while hidden; place it once it's shown.
  new MutationObserver(place).observe(bar, { attributes: true, attributeFilter: ['hidden'] });
  place();
}

const clamp = (v) => Math.min(1, Math.max(0, v));

function load() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY));
    if (p && Number.isFinite(p.fx) && Number.isFinite(p.fy)) return { fx: clamp(p.fx), fy: clamp(p.fy) };
  } catch {}
  return null;
}

function save(p) {
  try {
    if (p) localStorage.setItem(KEY, JSON.stringify(p));
    else localStorage.removeItem(KEY);
  } catch {}
}
