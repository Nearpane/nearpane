// The pen behind every Tabdoor illustration: black ink lines, flat white, yellow
// and grey fills, and the figures and props the scenes are put together from.
// Used by the blog, pricing and help art (art.ts) and the login page.

export const INK = '#0b0b0c';
export const Y = '#ffd400';
export const W = '#ffffff';
export const G = '#e6e3da';
export const line = `stroke="${INK}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"`;

export const rect = (x: number, y: number, w: number, h: number, fill = W, r = 12) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${line}/>`;
export const path = (d: string, fill = 'none') => `<path d="${d}" fill="${fill}" ${line}/>`;
export const dot = (x: number, y: number, r = 2.6, fill = INK) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
export const ring = (x: number, y: number, r: number, fill = W) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${line}/>`;

/** A browser window: frame, title bar and three dots. */
export function win(x: number, y: number, w: number, h: number, bar = W) {
  return `${rect(x, y, w, h)}<path d="M${x + 1.6} ${y + 26}V${y + 12}a10.4 10.4 0 0 1 10.4-10.4h${w - 23.2}a10.4 10.4 0 0 1 10.4 10.4V${y + 26}z" fill="${bar}"/>${path(`M${x} ${y + 26}H${x + w}`)}${[0, 1, 2].map((i) => ring(x + 16 + i * 13, y + 13, 3.6, i === 0 ? INK : W)).join('')}`;
}

/** Text lines: a few rounded strokes of the given lengths. */
export const lines = (x: number, y: number, ls: number[], gap = 14, c = G) =>
  ls.map((l, i) => `<path d="M${x} ${y + i * gap}h${l}" stroke="${c}" stroke-width="7" stroke-linecap="round"/>`).join('');

/** The mouse pointer, its tip at (x, y). */
export const pointer = (x: number, y: number, s = 1, fill = Y) =>
  `<path transform="translate(${x} ${y}) scale(${s})" d="M0 0l30 13-13 4-5 14z" fill="${fill}" ${line}/>`;

/**
 * A person from the waist up, head centred on (x, y). `look` turns the eyes
 * (-1 left, 1 right), `hair` picks a cut, `shirt` the colour.
 */
export function person(x: number, y: number, o: { look?: number; hair?: 'short' | 'bun' | 'curly'; shirt?: string; arms?: string } = {}) {
  const look = (o.look ?? 0) * 4;
  const hair = {
    short: `<path d="M-25 2c-5-24 10-36 27-34 18 2 28 16 23 34-6-9-16-14-28-14-9 0-16 6-22 14z" fill="${INK}"/>`,
    bun: `<circle cx="2" cy="-31" r="10" fill="${INK}"/><path d="M-25 4c-4-22 8-33 26-33 19 0 29 14 24 33-4-12-14-18-25-18-11 0-20 6-25 18z" fill="${INK}"/>`,
    curly: `<path d="M-27 6c-9-6-6-18 2-20-3-10 6-18 14-14 4-9 18-9 22-1 9-4 18 4 15 13 8 3 9 15 1 21-4-11-14-16-27-16-12 0-22 6-27 17z" fill="${INK}"/>`,
  }[o.hair ?? 'short'];
  return `<g transform="translate(${x} ${y})">
${path('M-38 104c0-44 14-66 38-66s38 22 38 66z', o.shirt ?? W)}
${o.arms ?? ''}
${ring(0, 0, 25)}${hair}
${dot(-8 + look, 4)}${dot(8 + look, 4)}${path(`M${-5 + look} 13q5 4 10 0`)}
</g>`;
}

/** Doodles: a four-point sparkle, a small circle and a squiggle. */
export const spark = (x: number, y: number, s = 1) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0-12q2 10 12 12-10 2-12 12-2-10-12-12 10-2 12-12z" fill="${INK}"/>`;
export const squiggle = (x: number, y: number) => path(`M${x} ${y}q8-10 16 0t16 0 16 0`);

/** A small face: dot eyes and a smile (or a frown), centred on (x, y). */
export const face = (x: number, y: number, sad = false) => `${dot(x - 16, y - 6, 3.6)}${dot(x + 16, y - 6, 3.6)}${path(sad ? `M${x - 9} ${y + 13}q9-9 18 0` : `M${x - 9} ${y + 8}q9 8 18 0`)}`;

/** A monitor on its stand, the screen's top left corner at (x, y). */
export const monitor = (x: number, y: number, w: number, h: number, fill = W) =>
  `${path(`M${x + w / 2 - 12} ${y + h}v20m24-20v20M${x + w / 2 - 34} ${y + h + 22}h68`)}${rect(x, y, w, h, fill, 14)}`;

/** A server box with `n` drives. */
export const rack = (x: number, y: number, w: number, n: number, fill = W) =>
  `${rect(x, y, w, n * 40, fill, 12)}${Array.from({ length: n }, (_, i) => (i ? path(`M${x} ${y + i * 40}h${w}`) : '') + dot(x + 20, y + 20 + i * 40, 4.4, i === 0 ? Y : INK) + lines(x + 38, y + 20 + i * 40, [w - 62])).join('')}`;

/** A coin with a dollar sign. */
export const coin = (x: number, y: number, r = 24, fill = Y) =>
  `${ring(x, y, r, fill)}<g transform="translate(${x} ${y}) scale(${r / 24})">${path('M8-7c-3-5-15-5-15 1 0 7 15 4 15 11 0 6-13 6-16 0M0-15v30')}</g>`;

/** A checkmark in a circle. */
export const check = (x: number, y: number, r = 20, fill = Y) => `${ring(x, y, r, fill)}<g transform="translate(${x} ${y}) scale(${r / 20})">${path('M-8 0l6 6 11-12')}</g>`;

/** The displacement filter that gives the lines their hand-drawn wobble. */
export const wobble = (id: string, seed: number) =>
  `<filter id="${id}" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="${seed}"/><feDisplacementMap in="SourceGraphic" scale="3"/></filter>`;
