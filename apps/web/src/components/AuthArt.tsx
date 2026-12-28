import { face, INK, lines, monitor, path, person, pointer, rect, ring, spark, squiggle, W, wobble, Y } from '../../blog/ink.ts';

// The pictures beside the login and sign-up forms, in the blog covers' style.
// Drawn on a 560 × 384 canvas.

/** The starting flag's black squares. */
const flag = [0, 1, 2, 3].flatMap(c => [0, 1, 2].map(r => (c + r) % 2 === 0 ? `<rect x="${c * 20}" y="${r * 18}" width="20" height="18" fill="${INK}"/>` : '')).join('');

const SCENE = {
  // Your desktop where you left it, glad to see you, and you waving back.
  login: `
${path('M22 340H538')}
${monitor(214, 52, 286, 212)}${path('M214 84h286')}${[0, 1, 2].map(i => ring(234 + i * 14, 68, 4, i === 0 ? INK : W)).join('')}
${rect(238, 106, 112, 80, '#fff1a8', 9)}${path('M238 126h112')}${lines(254, 146, [70, 46], 18, W)}
${rect(330, 130, 146, 104, W, 10)}${path('M330 152h146')}${face(403, 192)}
${pointer(292, 204, 1.5, W)}
${path('M323 286h68v54h-68z', W)}
${path('M196 340l10-26h302l10 26z', W)}${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => path(`M${232 + i * 30} 327h12`)).join('')}
<g transform="translate(-14 53) scale(1.12)">${person(104, 152, { look: 1, hair: 'bun', shirt: W, arms: path('M30 60c20-6 32-28 36-52') + ring(67, 1, 8) })}</g>
${rect(30, 300, 34, 40, W, 7)}${path('M30 310c-14 0-14 20 0 20')}${path('M40 290c-4-8 4-10 0-18M54 290c-4-8 4-10 0-18')}
${spark(176, 74, 1.2)}${spark(528, 120, 0.8)}${spark(40, 214, 0.8)}${squiggle(40, 92)}${path('M172 150l12-6M176 168l14 2')}`,

  // On your marks: a desktop on wheels, and someone with the starting flag.
  signup: `
${path('M22 340H538')}
${rect(232, 66, 256, 196, W, 16)}${path('M232 98h256')}${[0, 1, 2].map(i => ring(252 + i * 14, 82, 4, i === 0 ? INK : W)).join('')}
${face(360, 166)}${lines(272, 232, [74, 46], 14)}${rect(410, 216, 56, 26, Y, 9)}
${path('M218 262h284a10 10 0 0 1 10 10v18a10 10 0 0 1-10 10h-284a10 10 0 0 1-10-10v-18a10 10 0 0 1 10-10z', Y)}
${[270, 450].map(x => ring(x, 310, 30, W) + ring(x, 310, 10, INK) + path(`M${x} 288v6M${x} 326v6M${x - 22} 310h6M${x + 16} 310h6`)).join('')}
${ring(490, 64, 25, Y)}${path('M478 64h24M490 52v24')}
${path('M196 152h22M188 176h30M198 200h20')}
<g transform="translate(-16 53) scale(1.12)">${person(94, 152, { look: 1, hair: 'curly', shirt: Y, arms: path('M30 62c16-2 25-20 27-46') })}</g>
<g transform="translate(152 236) rotate(-4)">${path('M0 14V-176')}<g transform="translate(0 -176)"><rect width="80" height="54" fill="${W}"/>${flag}${path('M0 0h80v54h-80z')}</g></g>${ring(153, 232, 9)}
${spark(44, 84, 1.1)}${spark(322, 36, 0.9)}${squiggle(392, 34)}${spark(40, 214, 0.8)}`,
};

/** Decoration only; the text beside it says what matters. */
export function AuthArt({ mode }: { mode: keyof typeof SCENE }) {
  const id = `ink-${mode}`;
  return (
    <svg
      viewBox="0 0 560 384"
      className="block h-auto w-full"
      aria-hidden
      focusable="false"
      // Constant markup from the scenes above, nothing from the user or the network.
      dangerouslySetInnerHTML={{ __html: `<defs>${wobble(id, 3)}</defs><g filter="url(#${id})">${SCENE[mode]}</g>` }}
    />
  );
}
