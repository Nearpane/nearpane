// The blog: Markdown in blog/posts, turned into plain HTML pages at build
// time, so search engines and link previews read the whole article without
// running the React app. Nothing here loads JavaScript.
//
//   blog/posts/<slug>.en.md  ->  /blog/<slug>/
//   blog/posts/<slug>.zh.md  ->  /zh/blog/<slug>/
//   blog/posts/<slug>.ru.md  ->  /ru/blog/<slug>/
//
// Each file starts with a front matter block:
//
//   ---
//   title: …
//   description: …   (search result snippet and link preview; ~150 characters)
//   date: 2026-12-10
//   ---
//
// The listing pages (/blog/, /zh/blog/, /ru/blog/), RSS feeds and, when RDESK_SITE_URL is set at
// build time, a sitemap.xml and canonical links are generated too.
// `pnpm dev` serves the same pages from memory.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import type { Plugin } from 'vite';

const here = fileURLToPath(new URL('.', import.meta.url));
const POSTS = join(here, 'posts');
const FONT = join(here, '../node_modules/@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2');
const FONT_URL = '/blog/archivo.woff2';
// Archivo has no Cyrillic: Russian pages fall back to Roboto Flex, as the app does.
const FONT_RU = join(here, '../node_modules/@fontsource-variable/roboto-flex/files/roboto-flex-cyrillic-wght-normal.woff2');
const FONT_RU_URL = '/blog/roboto-flex-cyrillic.woff2';

type Lang = 'en' | 'zh' | 'ru';
const LANGS: Lang[] = ['en', 'zh', 'ru'];
const TAG: Record<Lang, string> = { en: 'en', zh: 'zh-Hans', ru: 'ru' };
const LABEL: Record<Lang, string> = { en: 'EN', zh: '中文', ru: 'RU' };

interface Post {
  slug: string;
  lang: Lang;
  title: string;
  description: string;
  date: string;
  html: string;
}

const UI = {
  en: {
    blog: 'Blog',
    blogTitle: 'rdesk blog',
    blogLede: 'What we are building, who it is for, and how people use it.',
    back: '← All posts',
    start: 'Try rdesk',
    pitch: 'A full desktop for your Linux server, in a browser tab. No ports to open, end-to-end encrypted, free during the beta.',
    home: 'Home',
    footer: 'Open source under AGPLv3',
    langs: 'Language',
    date: (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
  },
  zh: {
    blog: '博客',
    blogTitle: 'rdesk 博客',
    blogLede: '我们在做什么、为谁而做，以及大家怎么用它。',
    back: '← 全部文章',
    start: '试试 rdesk',
    pitch: '在浏览器标签页里打开 Linux 服务器的完整桌面。不开端口，端到端加密，测试期间免费。',
    home: '首页',
    footer: '以 AGPLv3 开源',
    langs: '语言',
    date: (d: string) => {
      const [y, m, day] = d.split('-').map(Number);
      return `${y} 年 ${m} 月 ${day} 日`;
    },
  },
  ru: {
    blog: 'Блог',
    blogTitle: 'Блог rdesk',
    blogLede: 'Что мы делаем, для кого и как люди этим пользуются.',
    back: '← Все статьи',
    start: 'Попробовать rdesk',
    pitch: 'Полноценный рабочий стол вашего Linux-сервера во вкладке браузера. Без открытых портов, со\u00a0сквозным шифрованием, бесплатно во\u00a0время беты.',
    home: 'Главная',
    footer: 'Открытый код под AGPLv3',
    langs: 'Язык',
    date: (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('ru-RU', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).replace(/\s*г\.$/, ''),
  },
} as const;

const base = (lang: Lang) => (lang === 'en' ? '/blog/' : `/${lang}/blog/`);
const postPath = (p: { slug: string; lang: Lang }) => `${base(p.lang)}${p.slug}/`;

// Russian typesetting, as on the landing page: one- and two-letter words and
// numbers stay with the next word, and a dash never starts a line. Only text
// outside tags and code is touched.
const ruWords = (s: string) => s.replace(/(^|[\s(«„])([а-яёА-ЯЁ]{1,2}|\d+) (?=\S)/g, '$1$2\u00a0').replace(/ —/g, '\u00a0—');
function typesetRu(html: string) {
  return html
    .split(/(<pre[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>|<[^>]+>)/)
    .map((part, i) => (i % 2 ? part : ruWords(ruWords(part))))
    .join('');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function readPosts(): Post[] {
  const marked = new Marked({ gfm: true });
  const posts: Post[] = [];
  for (const file of readdirSync(POSTS).sort()) {
    const m = /^(.+)\.(en|zh|ru)\.md$/.exec(file);
    if (!m) continue;
    const src = readFileSync(join(POSTS, file), 'utf8');
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(src);
    if (!fm) throw new Error(`blog/posts/${file}: no front matter`);
    const meta = Object.fromEntries(
      fm[1].split('\n').map((line) => {
        const i = line.indexOf(':');
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      }),
    );
    for (const k of ['title', 'description', 'date']) if (!meta[k]) throw new Error(`blog/posts/${file}: no ${k}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.date)) throw new Error(`blog/posts/${file}: date must be YYYY-MM-DD`);
    const lang = m[2] as Lang;
    const html = marked.parse(src.slice(fm[0].length)) as string;
    posts.push({ slug: m[1], lang, title: lang === 'ru' ? ruWords(ruWords(meta.title)) : meta.title, description: meta.description, date: meta.date, html: lang === 'ru' ? typesetRu(html) : html });
  }
  return posts.sort((a, b) => b.date.localeCompare(a.date));
}

function page(opts: { lang: Lang; path: string; title: string; description: string; alternates: { lang: Lang; path: string }[]; site: string; body: string; type: 'article' | 'website' }) {
  const ui = UI[opts.lang];
  const langs = opts.alternates.length > 1
    ? `<span class="seg" role="group" aria-label="${ui.langs}">${LANGS.flatMap((l) => {
        const a = opts.alternates.find((x) => x.lang === l);
        if (!a) return [];
        return l === opts.lang ? [`<b aria-current="true">${LABEL[l]}</b>`] : [`<a href="${a.path}" hreflang="${TAG[l]}" lang="${TAG[l]}">${LABEL[l]}</a>`];
      }).join('')}</span>`
    : '';
  const abs = (p: string) => (opts.site ? opts.site + p : p);
  const head = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${esc(opts.title)}</title>`,
    `<meta name="description" content="${esc(opts.description)}">`,
    `<meta name="theme-color" content="#f6f6f3">`,
    `<link rel="icon" href="/icon.svg" type="image/svg+xml">`,
    `<link rel="preload" href="${opts.lang === 'ru' ? FONT_RU_URL : FONT_URL}" as="font" type="font/woff2" crossorigin>`,
    `<meta property="og:type" content="${opts.type}">`,
    `<meta property="og:title" content="${esc(opts.title)}">`,
    `<meta property="og:description" content="${esc(opts.description)}">`,
    `<meta property="og:site_name" content="rdesk">`,
    `<meta property="og:locale" content="${{ en: 'en_US', zh: 'zh_CN', ru: 'ru_RU' }[opts.lang]}">`,
    `<meta name="twitter:card" content="summary">`,
    ...(opts.site ? [`<link rel="canonical" href="${abs(opts.path)}">`, `<meta property="og:url" content="${abs(opts.path)}">`] : []),
    ...opts.alternates.map((a) => `<link rel="alternate" hreflang="${TAG[a.lang]}" href="${abs(a.path)}">`),
    `<link rel="alternate" type="application/rss+xml" title="${esc(ui.blogTitle)}" href="${base(opts.lang)}feed.xml">`,
    `<style>@font-face{font-family:"Archivo Variable";font-style:normal;font-display:swap;font-weight:100 900;src:url(${FONT_URL}) format("woff2-variations");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}@font-face{font-family:"Roboto Flex Variable";font-style:normal;font-display:swap;font-weight:100 1000;src:url(${FONT_RU_URL}) format("woff2-variations");unicode-range:U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116}\n${readFileSync(join(here, 'blog.css'), 'utf8')}</style>`,
  ];
  return `<!doctype html>
<html lang="${TAG[opts.lang]}">
<head>
${head.join('\n')}
</head>
<body>
<header class="wrap top">
  <a class="logo" href="/" aria-label="rdesk"><i>›</i>rdesk</a>
  <nav><a class="lnk" href="${base(opts.lang)}">${ui.blog}</a>${langs}<a class="btn" href="/signup">${ui.start} →</a></nav>
</header>
${opts.body}
<footer class="wrap">
  <a class="logo" href="/"><i>›</i>rdesk</a>
  <span>${ui.footer}</span>
  <nav><a href="/">${ui.home}</a><a href="${base(opts.lang)}">${ui.blog}</a><a href="https://github.com/Nearpane/nearpane">GitHub</a></nav>
</footer>
</body>
</html>
`;
}

function build(site: string): Map<string, string | Buffer> {
  const posts = readPosts();
  const out = new Map<string, string | Buffer>();
  const ui = (l: Lang) => UI[l];

  for (const p of posts) {
    const alternates = posts.filter((q) => q.slug === p.slug).map((q) => ({ lang: q.lang, path: postPath(q) }));
    const body = `<main class="wrap post">
  <article>
    <a class="back" href="${base(p.lang)}">${ui(p.lang).back}</a>
    <time datetime="${p.date}">${ui(p.lang).date(p.date)}</time>
    <h1>${esc(p.title)}</h1>
    <div class="prose">${p.html}</div>
  </article>
  <aside class="cta">
    <p>${ui(p.lang).pitch}</p>
    <a class="btn" href="/signup">${ui(p.lang).start} →</a>
  </aside>
</main>`;
    out.set(`${postPath(p).slice(1)}index.html`, page({ lang: p.lang, path: postPath(p), title: `${p.title} · rdesk`, description: p.description, alternates, site, body, type: 'article' }));
  }

  for (const lang of LANGS) {
    const mine = posts.filter((p) => p.lang === lang);
    const list = mine
      .map((p) => `<li><a href="${postPath(p)}"><time datetime="${p.date}">${ui(lang).date(p.date)}</time><h2>${esc(p.title)}</h2><p>${esc(p.description)}</p><span>→</span></a></li>`)
      .join('\n');
    const body = `<main class="wrap index">
  <h1>${ui(lang).blog}<span>.</span></h1>
  <p class="lede">${ui(lang).blogLede}</p>
  <ul>${list}</ul>
</main>`;
    out.set(`${base(lang).slice(1)}index.html`, page({ lang, path: base(lang), title: ui(lang).blogTitle, description: ui(lang).blogLede, alternates: LANGS.map((l) => ({ lang: l, path: base(l) })), site, body, type: 'website' }));

    const link = (p: string) => (site ? site + p : p);
    const items = mine
      .map((p) => `<item><title>${esc(p.title)}</title><link>${link(postPath(p))}</link><guid>${link(postPath(p))}</guid><pubDate>${new Date(`${p.date}T00:00:00Z`).toUTCString()}</pubDate><description>${esc(p.description)}</description></item>`)
      .join('');
    out.set(`${base(lang).slice(1)}feed.xml`, `<?xml version="1.0" encoding="utf-8"?>\n<rss version="2.0"><channel><title>${esc(ui(lang).blogTitle)}</title><link>${link(base(lang))}</link><description>${esc(ui(lang).blogLede)}</description><language>${{ en: 'en', zh: 'zh-cn', ru: 'ru' }[lang]}</language>${items}</channel></rss>\n`);
  }

  if (site) {
    const urls = ['/', ...LANGS.map(base), ...posts.map(postPath)];
    out.set('sitemap.xml', `<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${site}${u}</loc></url>`).join('\n')}\n</urlset>\n`);
    out.set('robots.txt', `User-agent: *\nDisallow: /api/\nDisallow: /c/\nDisallow: /s/\nDisallow: /invite/\nSitemap: ${site}/sitemap.xml\n`);
  }
  out.set(FONT_URL.slice(1), readFileSync(FONT));
  out.set(FONT_RU_URL.slice(1), readFileSync(FONT_RU));
  return out;
}

export function blog(): Plugin {
  const site = (process.env.RDESK_SITE_URL ?? '').replace(/\/+$/, '');
  return {
    name: 'rdesk-blog',
    configureServer(server) {
      server.watcher.add(here);
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        if (!/^\/((zh|ru)\/)?blog(\/|$)/.test(path)) return next();
        const files = build(site);
        const key = /\.\w+$/.test(path) ? path.slice(1) : `${path.slice(1).replace(/\/$/, '')}/index.html`;
        const body = files.get(key);
        if (!body) return next();
        res.setHeader('content-type', key.endsWith('.html') ? 'text/html; charset=utf-8' : key.endsWith('.xml') ? 'application/xml; charset=utf-8' : 'font/woff2');
        res.end(body);
      });
    },
    generateBundle() {
      for (const [fileName, source] of build(site)) this.emitFile({ type: 'asset', fileName, source });
    },
  };
}
