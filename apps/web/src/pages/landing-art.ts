// The drawings of the illustrated landing page (LandingArt.tsx), after the
// "落地页 · 插画" design board: the same pen as the blog covers and the login
// page (blog/ink.ts). Constant markup, each drawing with its own wobble filter.

import { dot, face, G, INK, line, lines, monitor, path, person, pointer, rect, ring, spark, squiggle, W, win, wobble, Y } from '../../blog/ink.ts';

const at = (x: number, y: number, s: number, c: string, r = 0) => `<g transform="translate(${x} ${y}) scale(${s})${r ? ` rotate(${r})` : ''}">${c}</g>`;
const dash = (d: string) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="2 11"/>`;
const svg = (name: string, w: number, h: number, c: string) =>
  `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false"><defs>${wobble(`land-${name}`, name.length % 7)}</defs><g filter="url(#land-${name})">${c}</g></svg>`;

// The server: origin at the middle of its feet.
const srv = (o: { fill?: string; blind?: boolean; sad?: boolean; arms?: string } = {}) => `${rect(-62,-196,124,196,o.fill??W,16)}${path('M-62-116h124')}${[-94,-60,-26].map((y,i)=>dot(-42,y,4.4,i===0?Y:INK)+lines(-24,y,[62])+(i<2?path(`M-62 ${y+17}h124`):'')).join('')}${o.blind?`<path d="M-62-174h124v28h-124z" fill="${INK}"/>${path('M62-166l26-10M62-154l24 6')}${path('M-9-134q9 8 18 0')}`:face(0,-156,o.sad)}${o.arms??''}`;
const lock = (f = Y) => `${path('M-13 0v-12a13 13 0 0 1 26 0v12')}${rect(-21,-2,42,34,f,8)}${dot(0,14,3.6)}`;
const cloud = (f = W) => path('M-52 18c-22 0-24-30-2-32 2-24 38-30 46-8 14-12 38-2 34 16 24 0 22 24 2 24z',f);
const waves = (x: number, y: number, n: number, b: number, f = W) => `<path d="M${x} ${y}${'q18-13 36 0'.repeat(n)}V${b}H${x}z" fill="${f}" ${line}/>`;
const plane = `${path('M-34 4L34-22 12 28-4 10z',W)}${path('M34-22L-4 10v20l10-13')}`;
const palm = `${path('M-7 0c-4-44 2-84 18-116l12 4C10-78 8-40 9 0z',G)}${path('M16-114c-30-24-58-12-66 10 24-8 44-6 66-10z',Y)}${path('M16-114c6-34 38-42 58-26-22 4-38 12-58 26z',Y)}${path('M16-114c30-8 54 8 54 32-16-14-32-24-54-32z',Y)}${path('M16-114c-26 4-38 26-32 46 8-18 18-32 32-46z',Y)}`;
const boat = `${path('M-70-14h140l-22 36h-96z',W)}${path('M0-14v-92')}${path('M6-100c34 14 50 40 52 72H6z',W)}${path('M-6-84c-20 14-32 32-36 56h36z',G)}`;
const desk = `${at(96,226,1.18,person(0,0,{look:1,hair:'bun',shirt:W,arms:path('M30 60c20-6 32-28 36-52')+ring(67,1,8)}))}
${monitor(210,206,206,124)}${path('M210 230h206')}${[0,1,2].map(i=>ring(226+i*12,218,3.4,i===0?INK:W)).join('')}${rect(226,244,70,48,'#fff1a8',7)}${lines(238,262,[42,26],14,W)}${rect(312,244,88,70,W,8)}${face(356,278)}
${rect(20,352,430,17,W,6)}${path('M56 369v44M414 369v44')}${rect(36,320,28,32,W,6)}${path('M36 328c-13 0-13 17 0 17M44 310c-4-7 4-9 0-16M56 310c-4-7 4-9 0-16')}`;
const waveArm = path('M62-92c26-4 36-22 40-44')+ring(103,-145,8);

// Both stop at the page's content width, so the two shores are islands with ends of their own.
const hero = svg('hero', 1440,500,`
${at(620,92,1,cloud())}${at(1010,56,.8,cloud())}
${waves(396,440,25,520)}
${path('M4 512c4-58 12-96 44-100C180 402 330 402 462 412c40 4 48 46 62 100z','#f3efe6')}
${path('M978 512c14-52 58-94 126-102 100-9 190-8 286 0 30 4 40 44 46 102z','#f3efe6')}
${desk}
${at(700,452,.92,boat)}${path('M860 470q14-10 28 0t28 0M560 480q14-10 28 0t28 0M800 492q14-10 28 0t28 0')}
${path('M902 440c-4-26-24-34-38-30 2 16 16 26 38 30 0-24 16-38 34-34 0 18-14 30-34 34z',G)}
${dash('M424 250C560 104 960 96 1112 236')}
${at(770,128,1,rect(-76,-50,152,104,W)+path('M-76-24h152')+[0,1,2].map(i=>ring(-60+i*13,-37,3.6,i===0?INK:W)).join('')+at(0,12,.95,lock()))}
${at(1180,412,1.12,srv({arms:waveArm}))}${at(1330,412,1,palm)}
${spark(486,200)}${spark(1318,190,1.1)}${spark(560,60,.8)}${squiggle(884,60)}${spark(1060,330,.8)}`);
const heroS = svg('hero-small', 560,470,`
${waves(100,410,9,480)}
${path('M3 480c3-48 6-92 28-96 80-7 160-6 229 0 26 4 34 40 42 96z','#f3efe6')}
${path('M352 480c10-50 34-86 74-92 40-5 76-5 110-1 14 3 18 46 21 93z','#f3efe6')}
${at(6,86,.62,'<g transform="translate(0 66)">'+desk+'</g>')}
${dash('M268 236C310 120 380 120 420 176')}${at(338,96,.8,lock(W))}
${at(476,392,1,srv())}${at(60,60,.7,cloud())}${spark(220,60)}${spark(530,120,.8)}`);

const port = svg('port', 640,350,`
${path('M14 326h612')}
${win(34,120,196,150,W)}${face(132,204)}${lines(62,248,[84,30],14)}${path('M96 270v28m72-28v28M70 298h124')}${path('M96 298v28M168 298v28')}
${rect(306,132,92,194,G,4)}${path('M294 104h26v28h-26zM340 104h26v28h-26zM386 104h26v28h-26z',G)}${[164,196,228,260,292].map((y,i)=>path(`M306 ${y}h92M${i%2?330:352} ${y-32}v32${i%2?`M374 ${y-32}v32`:''}`)).join('')}${path('M352 292v34')}
${at(516,326,1.06,srv({arms:path('M-62-96c-26-2-34-20-38-40')+ring(-101,-143,8)}))}
${dash('M424 116C404 20 270 8 186 84')}${at(292,48,1,plane,-8)}${path('M200 70l-16 16 22 6')}
${spark(446,54)}${spark(596,84,.8)}${squiggle(40,70)}`);
const e2e = svg('e2e', 480,380,`<g transform="translate(0 30)">
${path('M14 326h452')}
${at(214,326,1.22,srv({blind:true,fill:W}))}
${path('M290 222c34 6 46-4 58-14M138 222c-26 14-36 34-34 54')}${ring(103,284,9)}
${at(382,196,1,rect(-62,-42,124,84,Y,9)+path('M-60-36L0 8l60-44')+at(0,14,.78,lock(W)),-7)}
${path('M42 326v-54')}${path('M42 276c-22-8-26-30 0-50 26 20 22 42 0 50z',Y)}
${path('M112 86c0-16 24-16 24 0 0 10-12 10-12 20')}${dot(124,118,3)}
${spark(330,86)}${spark(440,110,.8)}${squiggle(376,290)}</g>`);
const net = svg('net', 720,360,`
${at(170,62,1.15,cloud(G))}${[118,146,174,202].map((x,i)=>path(`M${x} ${98+i%2*8}l-7 18`)).join('')}${path('M222 92l-16 26h16l-10 26',Y)}
${at(560,46,.9,cloud(W))}
${waves(-10,276,21,370,W)}
${at(268,160,1.05,person(0,0,{look:1,hair:'curly',shirt:Y,arms:path('M28 58c18 6 30 2 40-6')}))}
${at(352,194,1,rect(-34,-28,84,58,W,8)+face(8,2)+path('M-44 40h104'),-4)}
${path('M168 244h264c-6 40-26 62-52 66H220c-28-4-46-26-52-66z',W)}${path('M182 268h236')}
${waves(-10,306,21,370,W)}${path('M60 332q14-10 28 0t28 0M300 338q14-10 28 0t28 0M520 334q14-10 28 0t28 0')}
${path('M560 312c12-26 40-36 76-36 40 0 70 14 80 36z','#f3efe6')}${at(640,280,.72,srv())}
${dash('M420 178C470 110 530 104 588 156')}${[[452,140],[502,112]].map(([x,y])=>rect(x-11,y-11,22,22,Y,5)).join('')}${at(548,214,1,rect(-11,-11,22,22,W,5),28)}${path('M540 176v14M556 180v10')}
${spark(420,60)}${spark(690,120,.8)}${squiggle(40,170)}`);

const flag = [0,1,2,3].flatMap(c=>[0,1,2].map(r=>(c+r)%2===0?`<rect x="${c*15}" y="${r*13}" width="15" height="13" fill="${INK}"/>`:'')).join('');
const finish = at(930,112,1,path('M0 0v-92')+at(0,-92,1,`<rect width="60" height="39" fill="${W}"/>${flag}${path('M0 0h60v39h-60z')}`));
const track = path('M10 112h980')+[120,300,480,660,840].map(x=>path(`M${x} 126h44`)).join('');
const fast = svg('fast', 1000,140,`${track}${finish}
${at(840,34,1.75,path('M0 0l30 13-13 4-5 14z',Y))}${path('M868 82c-6 10-16 14-26 14l-8 10M872 80c8 6 12 16 8 32h12')}${dot(862,52,2.8)}${dot(872,56,2.8)}
${path('M740 40h72M700 64h118M756 90h62')}${spark(660,44,.8)}`);
const slow = svg('slow', 1000,140,`${track}${finish}<g class="snail">
${path('M-74 112c18-14 40-14 70-14h52c10 0 14-8 14-22 0-16 26-16 28 2 2 22-14 34-32 34z',W)}${path('M72 62l-4-20M82 64l10-18')}${dot(68,40,4)}${dot(93,44,4)}${path('M74 90q6 4 11 0')}
${ring(4,70,31,Y)}${path('M4 70c0-9 14-7 13 4-1 14-26 14-27-3-1-22 34-26 40-2')}
${at(-54,2,.8,rect(0,0,90,50,W,8)+path('M0 14h90')+at(34,20,.8,path('M0 0l30 13-13 4-5 14z',W)))}</g>`);

const spots = [
 `${at(66,146,.66,srv())}${path('M112 74c14-2 20-6 28-12')}${win(124,18,84,64,Y)}${lines(140,60,[44,26],12,G)}${spark(30,20,.7)}`,
 `${win(22,24,150,112,W)}${rect(40,64,50,28,Y,7)}${lines(104,72,[44,30],14)}${pointer(72,82,.9)}<g transform="translate(164 104)">${path('M14 14l20 22')}${ring(0,0,21)}${path('M-8 0h16M0-8v16')}</g>${spark(196,34,.7)}`,
 `<g transform="translate(76 78)">${path('M0-34v-14')}${ring(0,-52,4.5,Y)}${rect(-36,-34,72,56,W,15)}${rect(-25,-21,50,20,INK,9)}${dot(-10,-11,3.6,Y)}${dot(10,-11,3.6,Y)}${path('M-8 10h16')}${path('M-28 22l-8 38h72l-8-38')}</g>${path('M136 64q34-34 68 0q-34 34-68 0z',W)}${ring(170,64,13,Y)}${dot(170,64,4.5)}${path('M146 38l-6-9M170 32v-11M194 38l6-9')}`,
 `${rect(20,46,180,78,W,10)}${[70,146].map(x=>ring(x,85,27,Y)+ring(x,85,6,INK)+[0,72,144,216,288].map(a=>`<g transform="translate(${x} 85) rotate(${a})">${path('M0-7c8-4 10-12 6-18')}</g>`).join('')).join('')}${path('M20 34v104M60 124v12h70v-12')}${path('M96 32c-4-7 4-9 0-16M118 32c-4-7 4-9 0-16')}`,
 `${at(56,56,.8,person(0,0,{look:1,hair:'bun',shirt:Y}))}${at(166,56,.8,person(0,0,{look:-1,hair:'short',shirt:Y}))}${at(111,42,.84,person(0,0,{hair:'curly'}))}${rect(16,116,190,28,W,7)}`,
].map((c, i) => svg(`use-${i + 1}`, 220, 150, c));
const ask = svg('ask', 420,330,`${at(150,170,1.4,person(0,0,{look:1,hair:'short',shirt:Y,arms:path('M-28 62c-14-10-8-34 12-42')}))}${path('M236 28h136a16 16 0 0 1 16 16v64a16 16 0 0 1-16 16h-96l-30 26 4-26h-14a16 16 0 0 1-16-16v-64a16 16 0 0 1 16-16z',W)}${path('M282 62c2-20 36-20 36 0 0 14-18 14-18 28')}${dot(300,106,3.8)}${path('M30 316h360')}${spark(66,66)}${spark(400,190,.8)}${squiggle(290,230)}`);
const last = svg('last', 690,430,`
${path('M14 406h662')}
${at(176,236,1.62,person(0,0,{look:1,hair:'bun',shirt:W,arms:path('M28 58c18 0 34-6 48-16M-6 66c26 14 54 8 80-8')}))}
${at(354,264,1,rect(-104,-86,208,140,W,14)+path('M-104-58h208')+[0,1,2].map(i=>ring(-86+i*13,-72,3.6,i===0?INK:W)).join('')+face(0,2)+path('M-12 54v18m24-18v18M-34 72h68'),-6)}
${at(552,406,1.4,srv({arms:path('M-62-92c-10-4-16-12-20-20')+path('M62-92c20-8 22-26 20-40')+ring(82,-141,7)}))}
${[[300,80],[366,48],[424,96],[250,120]].map(([x,y],i)=>at(x,y,1,i%2?rect(-7,-7,14,14,W,3):ring(0,0,7,INK),i*24)).join('')}
${spark(330,122,1.1)}${spark(626,70,.9)}${spark(60,120)}${squiggle(410,40)}`);

export const DRAWING = { hero, heroSmall: heroS, port, e2e, net, fast, slow, ask, last };
/** One for each thing people run on it ('works.1' and on). */
export const USES = spots;
