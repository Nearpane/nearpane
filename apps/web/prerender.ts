// Runs after `vite build`:
//
// - dist/app.html: the app without content, for its own addresses (/login,
//   /c/<id>, ...). docker/nginx.conf serves it.
// - On a hosted build with RDESK_SITE_URL set, the landing page as HTML in each
//   language: dist/index.html, dist/zh/index.html and dist/ru/index.html.
//   Visitors and crawlers get the text without running any JavaScript; the app
//   then takes over (src/main.tsx).

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { alternateLinks, esc, HREFLANG, jsonLd, landingPath, LANGS, REPO, socialImage } from './blog/shared.ts';

const root = fileURLToPath(new URL('.', import.meta.url));
const dist = join(root, 'dist');
const site = (process.env.RDESK_SITE_URL ?? '').trim().replace(/\/+$/, '');
const hosted = Boolean((process.env.RDESK_OPERATOR_NAME ?? '').trim());

/** Replace exactly one match, so a change to index.html can't quietly drop a tag. */
function swap(html: string, from: RegExp, to: string) {
  if (html.match(new RegExp(from, 'g'))?.length !== 1) throw new Error(`prerender.ts: index.html should have one ${from}`);
  return html.replace(from, () => to);
}

const shell = readFileSync(join(dist, 'index.html'), 'utf8');
writeFileSync(join(dist, 'app.html'), swap(shell, /<\/head>/, '  <meta name="robots" content="noindex" />\n  </head>'));

type Chunk = { file: string; css?: string[] };
const manifest = JSON.parse(readFileSync(join(dist, '.vite/manifest.json'), 'utf8')) as Record<string, Chunk>;
rmSync(join(dist, '.vite'), { recursive: true });

if (hosted && site) {
  // Inside node_modules, so the result finds react there.
  const out = join(root, 'node_modules/.prerender');
  await build({ root, logLevel: 'warn', build: { ssr: 'src/prerender.tsx', outDir: out, emptyOutDir: true, copyPublicDir: false, manifest: false, rollupOptions: { output: { entryFileNames: 'prerender.mjs' } } } });
  const { render } = (await import(pathToFileURL(join(out, 'prerender.mjs')).href)) as typeof import('./src/prerender.tsx');

  const chunk = manifest['src/pages/Landing.tsx'];
  if (!chunk) throw new Error('prerender.ts: no landing page in the build');
  const assets = [...(chunk.css ?? []).map((f) => `<link rel="stylesheet" crossorigin href="/${f}">`), `<link rel="modulepreload" crossorigin href="/${chunk.file}">`];

  for (const lang of LANGS) {
    const { html, title, description } = render(lang);
    const url = site + landingPath(lang);
    // Hides the page before it's painted when this visitor gets something else:
    // the dashboard (src/pages/Home.tsx), or, at /, the language they chose or
    // their browser's (initialLang in src/lib/i18n.tsx).
    const boot = `(function(){var h=false;try{h=localStorage.getItem('rdesk.signedin')==='1'}catch(e){}${
      lang === 'en'
        ? `if(!h){var k=/^(en|zh|ru)$/,l=new URLSearchParams(location.search).get('lang');if(!k.test(l)){try{l=localStorage.getItem('rdesk.lang')}catch(e){}}if(!k.test(l)){l=(navigator.languages||[navigator.language]).map(function(x){return x.toLowerCase().split('-')[0]}).find(function(x){return k.test(x)})||'en'}h=l!=='en'}`
        : ''
    }if(h)document.documentElement.classList.add('booting')})()`;
    const head = [
      `<link rel="canonical" href="${url}">`,
      ...alternateLinks(LANGS.map((l) => ({ lang: l, path: landingPath(l) })), site),
      `<meta property="og:url" content="${url}">`,
      `<meta property="og:locale" content="${{ en: 'en_US', zh: 'zh_CN', ru: 'ru_RU' }[lang]}">`,
      ...socialImage('launch', site),
      jsonLd({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebSite', name: 'Tabdoor', url: `${site}/` },
          { '@type': 'Organization', name: 'Tabdoor', url: `${site}/`, logo: `${site}/icon-512.png`, sameAs: [REPO] },
          { '@type': 'SoftwareApplication', name: 'Tabdoor', url, description, inLanguage: HREFLANG[lang], applicationCategory: 'UtilitiesApplication', operatingSystem: 'Linux, Windows', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
        ],
      }),
      ...assets,
      '<style>.booting #root{visibility:hidden}</style>',
      `<script>${boot}</script>`,
    ];
    let page = shell;
    page = swap(page, /<html lang="en">/, `<html lang="${HREFLANG[lang]}">`);
    page = swap(page, /<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
    page = swap(page, /<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${esc(description)}" />`);
    page = swap(page, /<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${esc(title)}" />`);
    page = swap(page, /<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${esc(description)}" />`);
    page = swap(page, /\s*<meta name="twitter:card" content="[^"]*" \/>/, '');
    page = swap(page, /<\/head>/, `  ${head.join('\n    ')}\n  </head>`);
    page = swap(page, /<div id="root"><\/div>/, `<div id="root">${html}</div>`);
    const file = join(dist, landingPath(lang), 'index.html');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, page);
  }
  rmSync(out, { recursive: true });
  console.log(`prerendered ${LANGS.map(landingPath).join(' ')}`);
}
