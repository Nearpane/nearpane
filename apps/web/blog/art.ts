// Cover illustrations: line art in black ink with flat white and yellow fills,
// a slight hand-drawn wobble (an SVG displacement filter) and a few doodles.
// One scene per post, chosen by its `cover` front matter, and one per topic of
// the pricing and help pages. Every scene is drawn on a 520 × 320 canvas; the
// cover places and scales it.

/** Scenes for blog posts. */
export const SCENES = ['launch', 'vps', 'compare', 'team', 'agent', 'speed'] as const;
/** Scenes for the pricing page (its header, then one per plan) and the help center (its header, then one per topic). */
const PAGE_SCENES = ['pricing', 'free', 'pro', 'crew', 'selfhost', 'help', 'start', 'install', 'connect', 'use', 'manage', 'secure', 'fix'] as const;
export type Scene = (typeof SCENES)[number] | (typeof PAGE_SCENES)[number];

/** Each scene's background. */
export const TINT: Record<Scene, string> = {
  launch: '#ffd400',
  vps: '#f3efe6',
  compare: '#fff1a8',
  team: '#f3efe6',
  agent: '#fff1a8',
  speed: '#ffd400',
  pricing: '#ffd400',
  free: '#f3efe6',
  pro: '#fff1a8',
  crew: '#f3efe6',
  selfhost: '#fff1a8',
  help: '#ffd400',
  start: '#fff1a8',
  install: '#f3efe6',
  connect: '#fff1a8',
  use: '#f3efe6',
  manage: '#fff1a8',
  secure: '#f3efe6',
  fix: '#fff1a8',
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

/** A small face: dot eyes and a smile (or a frown), centred on (x, y). */
const face = (x: number, y: number, sad = false) => `${dot(x - 16, y - 6, 3.6)}${dot(x + 16, y - 6, 3.6)}${path(sad ? `M${x - 9} ${y + 13}q9-9 18 0` : `M${x - 9} ${y + 8}q9 8 18 0`)}`;

/** A monitor on its stand, the screen's top left corner at (x, y). */
const monitor = (x: number, y: number, w: number, h: number, fill = W) =>
  `${path(`M${x + w / 2 - 12} ${y + h}v20m24-20v20M${x + w / 2 - 34} ${y + h + 22}h68`)}${rect(x, y, w, h, fill, 14)}`;

/** A server box with `n` drives. */
const rack = (x: number, y: number, w: number, n: number, fill = W) =>
  `${rect(x, y, w, n * 40, fill, 12)}${Array.from({ length: n }, (_, i) => (i ? path(`M${x} ${y + i * 40}h${w}`) : '') + dot(x + 20, y + 20 + i * 40, 4.4, i === 0 ? Y : INK) + lines(x + 38, y + 20 + i * 40, [w - 62])).join('')}`;

/** A coin with a dollar sign. */
const coin = (x: number, y: number, r = 24, fill = Y) =>
  `${ring(x, y, r, fill)}<g transform="translate(${x} ${y}) scale(${r / 24})">${path('M8-7c-3-5-15-5-15 1 0 7 15 4 15 11 0 6-13 6-16 0M0-15v30')}</g>`;

/** A checkmark in a circle. */
const check = (x: number, y: number, r = 20, fill = Y) => `${ring(x, y, r, fill)}<g transform="translate(${x} ${y}) scale(${r / 20})">${path('M-8 0l6 6 11-12')}</g>`;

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

  // A pointer racing across a browser tab, and someone timing it.
  speed: `
${win(190, 40, 296, 210)}
${lines(214, 96, [70, 46], 18)}${lines(214, 206, [58, 84], 18)}
${path('M226 142h112M250 164h94M214 186h118')}
${pointer(362, 126, 2.3, Y)}
${path('M446 112l14-10M452 134h18M446 156l14 10')}
${person(92, 192, { look: 1, hair: 'short', shirt: W, arms: path('M30 62c20 0 36-12 46-28') })}
${path('M176 176v-14M166 160h20M198 186l8-8')}${ring(176, 206, 30)}${path('M176 206l12-14')}${dot(176, 206, 3.4)}
${spark(150, 74)}${spark(498, 278, 0.7)}${squiggle(36, 84)}`,

  // Three desktops, each on a taller step, and someone with a coin.
  pricing: `
${rect(196, 248, 92, 46, W, 8)}${rect(288, 206, 92, 88, W, 8)}${rect(380, 158, 104, 136, W, 8)}
${win(204, 184, 76, 62)}${lines(218, 226, [44])}
${win(294, 126, 80, 78)}${lines(308, 168, [50, 34])}
${win(384, 58, 96, 98, W)}${check(432, 120, 19)}
${coin(242, 271, 15)}${coin(322, 250, 17)}${coin(346, 250, 17)}${coin(408, 226, 17)}${coin(432, 226, 17)}${coin(456, 226, 17)}
${path('M30 294h470')}
${person(96, 188, { look: 1, hair: 'curly', shirt: W, arms: path('M30 58c18-6 28-26 32-46') })}
${coin(162, 172, 25, W)}
${spark(140, 84)}${spark(338, 74, 0.8)}${squiggle(34, 74)}${squiggle(226, 124)}`,

  // One desktop, smiling, with a flower.
  free: `
${monitor(150, 64, 220, 150)}${path('M150 184h220')}${face(260, 122)}${rect(238, 192, 44, 13, Y, 6)}
${path('M100 262h320')}
${path('M420 210v34')}${path('M420 232c10-12 20-10 24-8-4 8-14 12-24 8z', Y)}${[[420, 184], [434, 196], [429, 212], [411, 212], [406, 196]].map(([x, y]) => ring(x, y, 9)).join('')}${ring(420, 200, 7, Y)}${path('M404 240h32l-5 22h-22z', W)}
${spark(108, 84)}${spark(400, 74, 0.8)}${squiggle(74, 150)}`,

  // A stack of desktops, the front one yellow, and a bolt.
  pro: `
${win(106, 40, 210, 130)}${win(142, 74, 210, 130)}${win(178, 108, 230, 146, Y)}
${lines(200, 160, [92, 64, 80, 48], 20)}
${rect(318, 152, 70, 82, INK, 12)}${path('M358 164l-20 32h14l-6 28 24-36h-15z', Y)}
${pointer(392, 226, 1.3, W)}
${spark(400, 62)}${spark(74, 196, 0.8)}${squiggle(74, 250)}`,

  // Three people behind one desk, sharing a screen.
  crew: `
${person(108, 150, { look: 1, hair: 'bun', shirt: Y })}
${person(412, 150, { look: -1, hair: 'short', shirt: Y })}
${person(260, 96, { look: 0, hair: 'curly', shirt: W })}
${rect(176, 156, 168, 104, W, 12)}${path('M176 182h168')}${[0, 1, 2].map((i) => ring(192 + i * 13, 169, 3.6, i === 0 ? INK : W)).join('')}${lines(196, 204, [84, 60, 74], 18)}${check(312, 222, 15)}
${path('M40 262h440')}
${spark(182, 54)}${spark(468, 78, 0.8)}${squiggle(34, 78)}${squiggle(340, 52)}`,

  // A server at home, with a face, under its own roof.
  selfhost: `
${rect(148, 128, 224, 146, W, 8)}${path('M122 142L260 34l138 108z', Y)}${ring(260, 100, 15)}${path('M260 86v28m-14-14h28')}
${rack(188, 158, 100, 2)}${path('M178 240h120')}${dot(222, 252, 3.4)}${dot(254, 252, 3.4)}${path('M231 257q7 6 14 0')}
${rect(314, 188, 40, 86, G, 6)}${dot(345, 234, 3.4)}
${path('M80 274h360')}
${path('M92 274v-34')}${path('M92 244c-24-6-28-34 0-56 28 22 24 50 0 56z', W)}
${path('M424 274v-22')}${path('M424 254c-18-4-22-26 0-44 22 18 18 40 0 44z', Y)}
${spark(116, 82)}${spark(424, 96, 0.8)}${squiggle(392, 52)}`,

  // Someone with a question, and a search that finds the answer.
  help: `
${win(206, 58, 276, 196)}
${rect(230, 102, 228, 34, W, 17)}${ring(250, 118, 6.5)}${path('M255 123l6 6')}${lines(276, 119, [84])}
${rect(230, 152, 228, 36, Y, 9)}${check(250, 170, 10, W)}${lines(274, 170, [120], 14, W)}
${lines(236, 210, [150, 104], 18)}
<g transform="translate(414 218)">${path('M17 17l26 28')}${ring(0, 0, 25)}${path('M-12-4c2-8 8-10 13-10')}</g>
${person(94, 192, { look: 1, hair: 'short', shirt: W, arms: path('M30 60c20 4 44-2 70-26') })}
${path('M70 38h78a14 14 0 0 1 14 14v52a14 14 0 0 1-14 14h-30l-14 18-6-18h-28a14 14 0 0 1-14-14v-52a14 14 0 0 1 14-14z', W)}${path('M98 66c1-14 24-14 24 0 0 9-12 9-12 19')}${dot(110, 98, 3)}
${spark(186, 38, 0.8)}${spark(496, 40)}${squiggle(300, 284)}`,

  // A big play button in a window, about to be pressed.
  start: `
${win(122, 44, 276, 200)}
${ring(260, 150, 50, Y)}${path('M246 126l38 24-38 24z', W)}
${lines(146, 96, [54, 36])}${lines(338, 200, [38, 28])}
${pointer(292, 184, 1.7, W)}
${path('M196 90q-14 12-18 30M324 90q14 12 18 30')}
${path('M74 274v-40')}${path('M74 240c-28-8-34-42 0-70 34 28 28 62 0 70z', W)}${path('M74 214l12-12M74 226l-12-12')}
${path('M440 274v-96')}${path('M440 180c20-12 32 10 50-2v42c-18 12-30-10-50 2z', Y)}
${path('M34 274h460')}
${spark(98, 72)}${spark(432, 92, 0.8)}${squiggle(420, 50)}`,

  // A box going into the server: one command in the terminal.
  install: `
${rect(52, 70, 226, 152, INK, 14)}<path d="M80 108l14 13-14 13" fill="none" stroke="${Y}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>${lines(108, 121, [118], 14, W)}${lines(82, 156, [92, 130], 22, '#6a6a70')}
${rack(342, 118, 124, 4)}
${path('M302 76c24-36 74-38 96-8')}${path('M402 48l-3 22-21-5')}
<g transform="translate(270 194) rotate(-8)">${rect(-34, -30, 68, 60, Y, 6)}${path('M-34-8h68M0-30v22')}${path('M-9 8q9 8 18 0')}</g>
${path('M34 278h452')}
${spark(478, 66)}${spark(40, 44, 0.8)}${squiggle(120, 250)}`,

  // A plug and a socket about to meet, a browser on one end, a server on the other.
  connect: `
${win(36, 54, 150, 122)}${lines(54, 100, [92, 64, 78], 18)}
${rack(364, 52, 116, 3)}
${path('M110 178c0 62 20 74 74 68')}
<g transform="translate(184 246) rotate(-6)">${path('M34-14h20M34 14h20')}${rect(-6, -26, 42, 52, Y, 10)}</g>
${path('M422 174c0 66-34 78-92 66')}
<g transform="translate(330 240) rotate(5)">${rect(-46, -27, 48, 54, W, 10)}${path('M-46-13h12M-46 13h12')}</g>
${path('M260 194v-20M238 200l-12-16M282 200l12-16')}
${spark(262, 84)}${spark(214, 44, 0.7)}${squiggle(248, 130)}${squiggle(30, 284)}`,

  // Hands on: keyboard and mouse, and a file on its way into the screen.
  use: `
${monitor(168, 34, 240, 158)}${path('M168 62h240')}${[0, 1, 2].map((i) => ring(186 + i * 13, 48, 3.6, i === 0 ? INK : W)).join('')}
${rect(192, 82, 96, 74, W, 8)}${lines(206, 104, [62, 44, 54], 18)}
${rect(308, 82, 76, 50, Y, 8)}${face(346, 108)}
${rect(152, 236, 214, 52, W, 10)}${[0, 1, 2, 3, 4, 5, 6].map((i) => rect(164 + i * 28, 246, 18, 11, i === 2 ? Y : W, 3)).join('')}${path('M196 274h120')}
${rect(396, 234, 38, 56, W, 19)}${path('M415 234v20')}
<g transform="translate(86 124) rotate(-10)">${path('M-28-38h38l20 20v58h-58z', Y)}${path('M10-38v20h20')}${path('M-14 4h30M-14 20h20')}</g>
${path('M100 186c10 14 30 14 44 0')}${path('M146 202l0-18-18 1')}
${spark(446, 74)}${spark(54, 58, 0.8)}${squiggle(424, 180)}`,

  // Sliders in a window, and someone setting them.
  manage: `
${win(196, 36, 290, 216)}
${[96, 142, 188].map((y, i) => `${path(`M224 ${y}h150`)}${ring([330, 262, 304][i], y, 13, i === 1 ? W : Y)}`).join('')}
${[96, 142, 188].map((y, i) => `${rect(402, y - 13, 56, 26, i === 1 ? G : Y, 13)}${ring(i === 1 ? 415 : 445, y, 13)}`).join('')}
${lines(226, 226, [92])}
${person(96, 190, { look: 1, hair: 'bun', shirt: Y, arms: path('M30 60c40 4 78-16 122-36') })}
${spark(152, 62)}${spark(44, 100, 0.8)}${squiggle(58, 48)}`,

  // A padlock that keeps watch, and its key.
  secure: `
${path('M202 138v-34c0-76 116-76 116 0v34')}${path('M224 138v-32c0-48 72-48 72 0v32')}
${rect(174, 136, 172, 132, Y, 20)}${face(260, 192)}${path('M260 226v16')}
<g transform="translate(422 176) rotate(28)">${path('M0 22v78M0 78h20M0 98h16')}${ring(0, 0, 25)}${ring(0, 0, 9, Y)}</g>
<g transform="translate(94 172)">${path('M0-52c16 12 32 14 46 14 0 50-16 78-46 94-30-16-46-44-46-94 14 0 30-2 46-14z', W)}${path('M-18 0l13 13 24-26')}</g>
${path('M130 278h260')}
${spark(384, 78)}${spark(146, 76, 0.8)}${squiggle(402, 48)}${squiggle(40, 268)}`,

  // A desktop under the weather, with a plaster, and someone with a spanner.
  fix: `
${monitor(214, 50, 244, 164)}${path('M214 184h244')}${face(336, 118, true)}
<g transform="translate(418 74) rotate(38)">${rect(-34, -12, 68, 24, Y, 12)}${rect(-11, -12, 22, 24, W, 3)}${dot(-4, -3, 1.8)}${dot(4, -3, 1.8)}${dot(-4, 4, 1.8)}${dot(4, 4, 1.8)}</g>
${path('M362 126c7 9 6 17 0 17s-7-8 0-17z', W)}
${person(98, 192, { look: 1, hair: 'curly', shirt: W, arms: path('M30 60c18-4 34-18 46-32') })}
<g transform="translate(180 214) rotate(34)">${path('M-8 26v-50c-16-8-18-28-6-40v22h28v-22c12 12 10 32-6 40v50a8 8 0 0 1-16 0z', Y)}</g>
${path('M196 268h280')}
${spark(166, 72)}${spark(486, 50, 0.8)}${squiggle(48, 64)}`,
};

let n = 0;
/** The scene as an inline SVG, with its own wobble filter id. */
export function art(scene: Scene, cls = 'art') {
  const id = `ink${++n}`;
  return `<svg class="${cls}" viewBox="0 0 520 320" aria-hidden="true" focusable="false"><defs><filter id="${id}" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="${n % 7}"/><feDisplacementMap in="SourceGraphic" scale="3"/></filter></defs><g filter="url(#${id})">${SCENE[scene]}</g></svg>`;
}
