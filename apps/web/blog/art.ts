// Cover illustrations: line art in black ink with flat white and yellow fills,
// a slight hand-drawn wobble (an SVG displacement filter) and a few doodles.
// One scene per post, chosen by its `cover` front matter. Every scene is drawn
// on a 520 × 320 canvas; the cover places and scales it.

export const SCENES = ['launch', 'vps', 'compare', 'team', 'agent'] as const;
export type Scene = (typeof SCENES)[number];

/** Each scene's background. */
export const TINT: Record<Scene, string> = {
  launch: '#ffd400',
  vps: '#f3efe6',
  compare: '#fff1a8',
  team: '#f3efe6',
  agent: '#fff1a8',
};

const INK = '#0b0b0c';
const Y = '#ffd400';
const W = '#ffffff';
const G = '#e6e3da';
const line = `stroke="${INK}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"`;

const rect = (x: number, y: number, w: number, h: number, fill = W, r = 12) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${line}/>`;
const path = (d: string, fill = 'none') => `<path d="${d}" fill="${fill}" ${line}/>`;
const dot = (x: number, y: number, r = 2.6, fill = INK) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const ring = (x: number, y: number, r: number, fill = W) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${line}/>`;

/** A browser window: frame, title bar and three dots. */
function win(x: number, y: number, w: number, h: number, bar = W) {
  return `${rect(x, y, w, h)}<path d="M${x + 1.6} ${y + 26}V${y + 12}a10.4 10.4 0 0 1 10.4-10.4h${w - 23.2}a10.4 10.4 0 0 1 10.4 10.4V${y + 26}z" fill="${bar}"/>${path(`M${x} ${y + 26}H${x + w}`)}${[0, 1, 2].map((i) => ring(x + 16 + i * 13, y + 13, 3.6, i === 0 ? INK : W)).join('')}`;
}

/** Text lines: a few rounded strokes of the given lengths. */
const lines = (x: number, y: number, ls: number[], gap = 14, c = G) =>
  ls.map((l, i) => `<path d="M${x} ${y + i * gap}h${l}" stroke="${c}" stroke-width="7" stroke-linecap="round"/>`).join('');

/** The mouse pointer, its tip at (x, y). */
const pointer = (x: number, y: number, s = 1, fill = Y) =>
  `<path transform="translate(${x} ${y}) scale(${s})" d="M0 0l30 13-13 4-5 14z" fill="${fill}" ${line}/>`;

/**
 * A person from the waist up, head centred on (x, y). `look` turns the eyes
 * (-1 left, 1 right), `hair` picks a cut, `shirt` the colour.
 */
function person(x: number, y: number, o: { look?: number; hair?: 'short' | 'bun' | 'curly'; shirt?: string; arms?: string } = {}) {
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
const spark = (x: number, y: number, s = 1) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0-12q2 10 12 12-10 2-12 12-2-10-12-12 10-2 12-12z" fill="${INK}"/>`;
const squiggle = (x: number, y: number) => path(`M${x} ${y}q8-10 16 0t16 0 16 0`);

const SCENE: Record<Scene, string> = {
  // A browser tab with a whole desktop inside, and someone waving at it.
  launch: `
${win(178, 38, 300, 216)}
${rect(200, 86, 150, 96)}${path('M200 108h150')}${lines(216, 128, [92, 64, 78])}
${rect(318, 120, 138, 108, W)}${path('M318 142h138')}${rect(334, 160, 56, 50, INK, 10)}<path d="M354 174l12 11-12 11" fill="none" stroke="${Y}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>${lines(404, 168, [36, 24, 30])}
${pointer(264, 196, 1.3, W)}
${person(96, 188, { look: 1, hair: 'bun', shirt: W, arms: path('M30 58c18-8 30-30 34-52', 'none') + ring(66, 2, 7) })}
${spark(140, 70)}${spark(494, 280, 0.7)}${squiggle(30, 70)}`,

  // A server with no screen, and its desktop in a browser tab, joined by a
  // dashed line with a lock on it.
  vps: `
${rect(58, 92, 112, 240, W, 14)}${[124, 168, 212, 256].map((y, i) => path(`M58 ${y + 20}h112`) + dot(78, y, 4, i === 1 ? Y : INK) + lines(96, y, [52])).join('')}
${dot(96, 108)}${dot(132, 108)}${path('M106 116q8 6 16 0')}
<path d="M176 200c40 0 50-70 92-70" fill="none" stroke="${INK}" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="2 10"/>
${win(262, 46, 228, 192)}
${rect(282, 92, 112, 76)}${path('M282 112h112')}${lines(296, 130, [70, 48, 60])}
${rect(406, 92, 66, 30, Y, 9)}${rect(406, 134, 66, 30, W, 9)}
${path('M262 214h228')}${[288, 310, 332].map((x) => rect(x - 7, 220, 14, 12, G, 4)).join('')}
${pointer(360, 150)}
${path('M200 158v-10a12 12 0 0 1 24 0v10')}${rect(192, 156, 40, 32, Y, 8)}${dot(212, 170, 3.4)}
${spark(470, 30)}${spark(214, 64, 0.7)}${squiggle(390, 284)}`,

  // Three options; the last one lifted, yellow and ticked.
  compare: `
${win(34, 108, 138, 124)}${lines(52, 156, [92, 64, 80])}${path('M84 200l14 14m0-14l-14 14')}
${win(190, 108, 138, 124)}${lines(208, 156, [92, 64, 80])}${path('M240 207h26')}
${win(346, 74, 144, 148, Y)}${lines(366, 124, [96, 70], 14, W)}${ring(418, 176, 24, W)}${path('M406 176l9 9 17-18')}
${path('M306 54c30-30 74-26 96 4', 'none')}${path('M392 46l10 12-14 4')}
${person(262, 256, { look: 1, hair: 'curly', shirt: Y })}
${spark(470, 40)}${spark(58, 70, 0.8)}${squiggle(70, 270)}`,

  // Two people and a server between them; one hands the other a link.
  team: `
${win(186, 34, 152, 120)}${lines(204, 80, [100, 70, 86])}
${ring(338, 40, 20, Y)}${path('M338 30v11l7 5')}
${person(90, 196, { look: 1, hair: 'short', shirt: Y, arms: path('M30 62c22 4 46-4 64-16') })}
${person(430, 196, { look: -1, hair: 'bun', shirt: W, arms: path('M-30 62c-22 4-46-4-64-16') })}
<g transform="translate(262 232) rotate(-30)"><rect x="-38" y="-13" width="46" height="26" rx="13" fill="none" stroke="${Y}" stroke-width="10"/><rect x="-38" y="-13" width="46" height="26" rx="13" fill="none" ${line}/><rect x="-8" y="-13" width="46" height="26" rx="13" fill="none" stroke="${W}" stroke-width="10"/><rect x="-8" y="-13" width="46" height="26" rx="13" fill="none" ${line}/></g>
${spark(260, 196, 0.8)}${spark(40, 54)}${spark(486, 80, 0.7)}${squiggle(400, 40)}`,

  // An AI agent at work inside a browser tab, and someone watching with a coffee.
  agent: `
${win(196, 30, 292, 222)}
<g transform="translate(334 128)">${path('M0-42v-14')}${ring(0, -60, 5, Y)}${rect(-38, -42, 76, 60, W, 16)}${rect(-26, -28, 52, 22, INK, 10)}${dot(-11, -17, 4, Y)}${dot(11, -17, 4, Y)}${path('M-30 18l-8 32h76l-8-32')}</g>
${rect(268, 182, 132, 46, G, 8)}${path('M268 182l14-22h104l14 22')}
${lines(420, 76, [44, 30, 38])}${rect(420, 128, 48, 20, Y, 7)}
${person(96, 196, { look: 1, hair: 'curly', shirt: W, arms: path('M24 64c14 2 22-6 28-14') })}
${rect(118, 232, 32, 36, Y, 6)}${path('M150 240c12 0 12 18 0 18')}${path('M126 222c-4-8 4-10 0-18M140 222c-4-8 4-10 0-18', 'none')}
${spark(160, 60)}${spark(40, 110, 0.7)}${squiggle(70, 50)}`,
};

let n = 0;
/** The scene as an inline SVG, with its own wobble filter id. */
export function art(scene: Scene, cls = 'art') {
  const id = `ink${++n}`;
  return `<svg class="${cls}" viewBox="0 0 520 320" aria-hidden="true" focusable="false"><defs><filter id="${id}" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="${n % 7}"/><feDisplacementMap in="SourceGraphic" scale="3"/></filter></defs><g filter="url(#${id})">${SCENE[scene]}</g></svg>`;
}
