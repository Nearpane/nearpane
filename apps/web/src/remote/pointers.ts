// The other people's pointers, when several browsers are on one desktop: an
// arrow in each one's colour with their name, placed in remote pixels. The
// colour number comes from the agent (collab.rs) and stays theirs while they
// are here, so everyone sees the same person in the same colour.

import { personName } from './text';

/** Bright enough for the dark name on them, and on light or dark desktops. */
const COLORS = ['#ff7a70', '#4fb3ff', '#4ed67a', '#c69aff', '#ffa63d'];

export const personColor = (n: number) => COLORS[Math.abs(Math.trunc(n)) % COLORS.length];

/** Someone only watching who hasn't moved for this long is out of the way. */
const STILL_AFTER_MS = 4000;

interface People {
  people: string[];
  colors: number[];
  me: number;
  holder: number | null;
}

export interface PeoplePointers {
  /** Who is here now; null: not connected. */
  setRoom(room: People | null): void;
  /** Colour `c`'s pointer moved to remote pixel (x, y); null: the holder's. */
  move(c: number | null, x: number, y: number): void;
  dispose(): void;
}

export function createPeoplePointers(video: HTMLVideoElement, layer: HTMLElement): PeoplePointers {
  interface Pointer {
    el: HTMLElement;
    name: HTMLElement;
    x: number;
    y: number;
    timer?: ReturnType<typeof setTimeout>;
  }
  const pointers = new Map<number, Pointer>();
  let room: People | null = null;

  const holderColor = () => (room && room.holder !== null ? room.colors[room.holder] : null);

  /** "ann@example.com" → "ann": enough beside a pointer (the menu has it all). */
  const nameOf = (c: number) => {
    const i = room?.colors.indexOf(c) ?? -1;
    return i < 0 ? '' : personName(room!.people[i]).replace(/(.)@.*$/, '$1');
  };

  function place(p: Pointer) {
    if (!video.videoWidth || !video.videoHeight) return;
    const r = video.getBoundingClientRect();
    const s = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
    const x = r.left + (r.width - video.videoWidth * s) / 2 + Math.min(Math.max(p.x, 0), video.videoWidth - 1) * s;
    const y = r.top + (r.height - video.videoHeight * s) / 2 + Math.min(Math.max(p.y, 0), video.videoHeight - 1) * s;
    p.el.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** The holder's pointer always shows; a watcher's fades once it rests. */
  function rest(c: number, p: Pointer) {
    clearTimeout(p.timer);
    p.el.classList.remove('still');
    if (c !== holderColor()) p.timer = setTimeout(() => p.el.classList.add('still'), STILL_AFTER_MS);
  }

  function remove(c: number) {
    const p = pointers.get(c);
    if (!p) return;
    clearTimeout(p.timer);
    p.el.remove();
    pointers.delete(c);
  }

  function create(c: number): Pointer {
    const el = document.createElement('div');
    el.className = 'person';
    el.style.setProperty('--person', personColor(c));
    el.innerHTML =
      '<svg viewBox="0 0 18 22"><path d="M1 1v17l4.6-4.3 3 6.8 3-1.3-3-6.7H15z" fill="currentColor" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = nameOf(c);
    el.append(name);
    layer.append(el);
    const p: Pointer = { el, name, x: 0, y: 0 };
    pointers.set(c, p);
    return p;
  }

  const placeAll = () => pointers.forEach(place);
  window.addEventListener('resize', placeAll);
  video.addEventListener('resize', placeAll); // video dimensions changed

  return {
    setRoom(next) {
      const before = holderColor();
      room = next;
      for (const c of [...pointers.keys()]) {
        // Gone, or a late message made one for someone who left.
        if (!room || !room.colors.includes(c) || c === room.colors[room.me]) remove(c);
        else pointers.get(c)!.name.textContent = nameOf(c);
      }
      // Control changed hands: whose pointer always shows did too.
      if (before !== holderColor()) pointers.forEach((p, c) => rest(c, p));
    },
    move(n, x, y) {
      const c = n ?? holderColor();
      if (!room || c === null || !Number.isFinite(x) || !Number.isFinite(y)) return;
      if (!room.colors.includes(c) || c === room.colors[room.me]) return;
      const p = pointers.get(c) ?? create(c);
      p.x = x;
      p.y = y;
      place(p);
      rest(c, p);
    },
    dispose() {
      window.removeEventListener('resize', placeAll);
      video.removeEventListener('resize', placeAll);
      [...pointers.keys()].forEach(remove);
    },
  };
}
