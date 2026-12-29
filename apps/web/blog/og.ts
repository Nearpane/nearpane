// Draws the link preview pictures, public/og/<scene>.png (1200 x 630), from the
// cover illustrations. Run it after changing art.ts, and commit the result:
//   node apps/web/blog/og.ts        (needs Chrome; CHROME=<path> to pick one)

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { art, TINT } from './art.ts';
import { SOCIAL } from './shared.ts';

const out = fileURLToPath(new URL('../public/og/', import.meta.url));
const font = new URL('../node_modules/@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2', import.meta.url).href;
const tmp = mkdtempSync(join(tmpdir(), 'og-'));
mkdirSync(out, { recursive: true });
for (const scene of SOCIAL) {
  const html = join(tmp, `${scene}.html`);
  writeFileSync(
    html,
    `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Archivo;font-weight:100 900;src:url(${font})}
body{margin:0;width:1200px;height:630px;overflow:hidden;position:relative;background:${TINT[scene]}}
.art{position:absolute;right:40px;bottom:0;width:960px}
.logo{position:absolute;left:48px;top:40px;display:flex;align-items:center;gap:14px;font:800 40px Archivo;letter-spacing:-.02em;color:#0b0b0c}
.logo i{display:grid;place-items:center;width:52px;height:52px;border-radius:14px;background:#0b0b0c;color:#ffd400;font-style:normal;padding-bottom:4px;box-sizing:border-box}
</style>${art(scene)}<div class="logo"><i>›</i>Tabdoor</div>`,
  );
  execFileSync(process.env.CHROME ?? 'google-chrome', ['--headless=new', `--user-data-dir=${join(tmp, 'profile')}`, '--allow-file-access-from-files', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1200,630', '--virtual-time-budget=2000', `--screenshot=${join(out, `${scene}.png`)}`, `file://${html}`], { stdio: 'ignore' });
}
rmSync(tmp, { recursive: true, force: true });
