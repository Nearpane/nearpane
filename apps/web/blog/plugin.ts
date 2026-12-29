// The blog: Markdown in blog/posts, turned into plain HTML pages at build
// time, so search engines and link previews read the whole article without
// running the React app. Laid out after the "博客 · 黄色" and "博客文章 · 黄色"
// design boards: the landing page's header and footer, Inter for text,
// Archivo for headings.
//
//   blog/posts/<slug>.en.md  ->  /blog/<slug>/
//   blog/posts/<slug>.zh.md  ->  /zh/blog/<slug>/
//   blog/posts/<slug>.ru.md  ->  /ru/blog/<slug>/
//
// Each file starts with a front matter block:
//
//   ---
//   title: …
//   description: …   (the lede, search snippet and link preview; ~150 characters)
//   date: 2026-12-10
//   category: launch | guide | story
//   cover: launch | vps | compare | team | agent | speed   (an illustration from art.ts)
//   ---
//
// In the text, `## headings` make the table of contents, a numbered list is
// drawn as step cards, a bulleted list with ticks, and a `> quote` as a pull
// quote. The newest post leads the listing.
//
// Listing pages (/blog/, /zh/blog/, /ru/blog/), RSS feeds and, when
// RDESK_SITE_URL is set at build time, a sitemap.xml, robots.txt and canonical
// links are generated too. `pnpm dev` serves the same pages from memory.
//
// Search engines, all optional and set at build time (see deploy/SEO.md):
//   RDESK_GOOGLE_SITE_VERIFICATION  Search Console's meta tag token
//   RDESK_BING_SITE_VERIFICATION    Bing Webmaster Tools' msvalidate.01 token
//   RDESK_INDEXNOW_KEY              serves /<key>.txt, so IndexNow pings
//                                   (deploy/indexnow.mjs) are accepted
// The verification tags go on every blog page and on the app's index.html.
//
// This plugin also builds the pricing page (pricing.ts -> /pricing/) and the
// help center (help.ts -> /help/), in the same look and languages.
//
// All of this but the help center is for a hosted service's public site, and
// is built only when the operator is named at build time (a "hosted build").
// The plain open-source build has the help center alone: no blog, prices or
// legal pages, and no landing page; `/` goes straight to logging in
// (src/lib/hosted.ts).
//
// Legal pages (legal/*.md -> /legal/<name>/: terms, privacy, refunds), in
// English, fill in the operator's details:
//   RDESK_OPERATOR_NAME     who runs the service (a person's or company's legal name)
//   RDESK_OPERATOR_EMAIL    contact address for support, privacy and refunds
//   RDESK_OPERATOR_COUNTRY  whose law governs the terms, e.g. "Germany"
//   RDESK_OPERATOR_ADDRESS  optional postal address
// The texts fill in {{name}}, {{email}}, {{country}}, {{address}} and {{site}}.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import type { Plugin } from 'vite';
import { SCENES } from './art.ts';
import { HELP, helpPages } from './help.ts';
import { pricingBody, pricingMeta } from './pricing.ts';
import { alternateLinks, ARROW, blogPath as base, esc, frontMatter, helpPath, HREFLANG as TAG, jsonLd, landingPath, type Lang, LANGS, picture, pricingPath, REPO, ru2, type SOCIAL, socialImage, typesetRu } from './shared.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const POSTS = join(here, 'posts');
const LEGAL = join(here, '../legal');
const modules = join(here, '../node_modules');

// Fonts, served next to the pages. Archivo has no Cyrillic: Russian headings
// fall back to Roboto Flex, as in the app. Inter covers Cyrillic text.
const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const CYRILLIC = 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116';
const FONTS = [
  { family: 'Archivo Variable', weight: '100 900', range: LATIN, url: '/blog/fonts/archivo-latin.woff2', file: '@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2', ru: false },
  { family: 'Inter Variable', weight: '100 900', range: LATIN, url: '/blog/fonts/inter-latin.woff2', file: '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', ru: false },
  { family: 'Inter Variable', weight: '100 900', range: CYRILLIC, url: '/blog/fonts/inter-cyrillic.woff2', file: '@fontsource-variable/inter/files/inter-cyrillic-wght-normal.woff2', ru: true },
  { family: 'Roboto Flex Variable', weight: '100 1000', range: CYRILLIC, url: '/blog/fonts/roboto-flex-cyrillic.woff2', file: '@fontsource-variable/roboto-flex/files/roboto-flex-cyrillic-wght-normal.woff2', ru: true },
];

const env = (k: string) => (process.env[k] ?? '').trim();
const TOKEN = /^[A-Za-z0-9_-]{8,128}$/;
function verification() {
  const tags: string[] = [];
  for (const [name, k] of [['google-site-verification', 'RDESK_GOOGLE_SITE_VERIFICATION'], ['msvalidate.01', 'RDESK_BING_SITE_VERIFICATION']]) {
    const v = env(k);
    if (!v) continue;
    if (!TOKEN.test(v)) throw new Error(`${k}: expected the token alone, not the whole <meta> tag`);
    tags.push(`<meta name="${name}" content="${v}">`);
  }
  return tags;
}

/** The service's operator, from the environment; null (no legal pages) unless name, email and country are all set. */
function operator() {
  const o = { name: env('RDESK_OPERATOR_NAME'), email: env('RDESK_OPERATOR_EMAIL'), country: env('RDESK_OPERATOR_COUNTRY'), address: env('RDESK_OPERATOR_ADDRESS') };
  const set = [o.name, o.email, o.country].filter(Boolean).length;
  if (set === 0) return null;
  if (set < 3) throw new Error('RDESK_OPERATOR_NAME, RDESK_OPERATOR_EMAIL and RDESK_OPERATOR_COUNTRY go together: set all three, or none');
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(o.email)) throw new Error('RDESK_OPERATOR_EMAIL: expected an email address');
  return o;
}
type Operator = NonNullable<ReturnType<typeof operator>>;

const LEGAL_PAGES = ['terms', 'privacy', 'refunds'] as const;
const legalPath = (name: string) => `/legal/${name}/`;

type Category = 'launch' | 'guide' | 'story';
const LABEL: Record<Lang, string> = { en: 'EN', zh: '中文', ru: 'RU' };

interface Post {
  slug: string;
  lang: Lang;
  title: string;
  description: string;
  date: string;
  category: Category;
  /** When the text last changed: `updated` in the front matter, else the date. */
  updated: string;
  cover: (typeof SCENES)[number];
  minutes: number;
  toc: { id: string; text: string }[];
  html: string;
}

const UI = {
  en: {
    features: 'Features', speed: 'Speed', pricing: 'Pricing', help: 'Help', blog: 'Blog', login: 'Log in', signup: 'Sign up',
    langs: 'Language', sections: 'Sections', footerLinks: 'Footer links', footer: 'Open source under AGPLv3',
    terms: 'Terms', privacy: 'Privacy', refunds: 'Refunds', updated: 'Last updated',
    blogTitle: 'Tabdoor blog', kicker: 'News and stories', h1a: 'What we’re building,', h1b: 'and how people use it.',
    lede: 'New features, beta updates, and the real problems developers and teams solve with Tabdoor.',
    all: 'All', categories: 'Categories', rss: 'RSS feed',
    cat: { launch: 'Product news', guide: 'Guides', story: 'Use cases' },
    team: 'The Tabdoor team', read: (m: number) => `${m} min read`,
    subT: 'Hear about new posts', subD: 'Subscribe over RSS, or watch the repository’s releases on GitHub.', watch: '★ Watch on GitHub',
    finalA: 'Give your server', finalB: 'a screen.', start: 'Start in one command →', github: 'View on GitHub',
    crumb: 'Where you are', toc: 'In this post', share: 'Share', copy: 'Copy link', copied: 'Copied', shareX: 'Share on X',
    ctaT: 'A desktop in your browser, about a minute from now.', ctaD: 'Free during the beta: up to 2 desktops, teams of up to 3.',
    next: 'Keep reading',
    log: ['open settings', 'fill in the form', 'waiting for you…'],
    date: (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
  },
  zh: {
    features: '功能', speed: '速度', pricing: '价格', help: '帮助', blog: '博客', login: '登录', signup: '注册',
    langs: '语言', sections: '页面导航', footerLinks: '页脚链接', footer: '以 AGPLv3 开源',
    terms: '服务条款', privacy: '隐私政策', refunds: '退款政策', updated: '最后更新',
    blogTitle: 'Tabdoor 博客', kicker: '产品动态与使用故事', h1a: 'Tabdoor 在做什么，', h1b: '大家怎么用它。',
    lede: '新功能、测试版进展，以及开发者和团队拿 Tabdoor 解决问题的真实场景。',
    all: '全部', categories: '分类', rss: 'RSS 订阅',
    cat: { launch: '产品发布', guide: '指南', story: '使用场景' },
    team: 'Tabdoor 团队', read: (m: number) => `阅读约 ${m} 分钟`,
    subT: '新文章发布时告诉你', subD: '用 RSS 订阅，或者在 GitHub 上关注仓库的 Releases。', watch: '★ 在 GitHub 上关注',
    finalA: '给你的服务器', finalB: '一块屏幕。', start: '一条命令开始 →', github: '在 GitHub 上查看',
    crumb: '位置', toc: '本文目录', share: '分享', copy: '复制链接', copied: '已复制', shareX: '分享到 X',
    ctaT: '一分钟后，你就能在浏览器里看到桌面。', ctaD: '测试期间免费：最多 2 台桌面，团队最多 3 人。',
    next: '继续阅读',
    log: ['打开设置页', '填写表单', '需要确认，等你接手…'],
    date: (d: string) => {
      const [y, m, day] = d.split('-').map(Number);
      return `${y} 年 ${m} 月 ${day} 日`;
    },
  },
  ru: {
    features: 'Возможности', speed: 'Скорость', pricing: 'Цены', help: 'Помощь', blog: 'Блог', login: 'Войти', signup: 'Регистрация',
    langs: 'Язык', sections: 'Разделы', footerLinks: 'Ссылки внизу страницы', footer: 'Открытый код под AGPLv3',
    terms: 'Условия', privacy: 'Конфиденциальность', refunds: 'Возврат средств', updated: 'Обновлено',
    blogTitle: 'Блог Tabdoor', kicker: 'Новости и истории', h1a: 'Что мы делаем', h1b: 'и как этим пользуются.',
    lede: 'Новые возможности, ход беты и реальные задачи, которые разработчики и команды решают с Tabdoor.',
    all: 'Все', categories: 'Рубрики', rss: 'RSS',
    cat: { launch: 'Новости продукта', guide: 'Руководства', story: 'Сценарии' },
    team: 'Команда Tabdoor', read: (m: number) => `${m} мин чтения`,
    subT: 'Узнавайте о новых статьях', subD: 'Подпишитесь через RSS или следите за релизами репозитория на GitHub.', watch: '★ Следить на GitHub',
    finalA: 'Дайте серверу', finalB: 'экран.', start: 'Начать одной командой →', github: 'Открыть на GitHub',
    crumb: 'Где вы', toc: 'В этой статье', share: 'Поделиться', copy: 'Скопировать ссылку', copied: 'Скопировано', shareX: 'Поделиться в X',
    ctaT: 'Рабочий стол в браузере примерно через минуту.', ctaD: 'Бесплатно во время беты: до 2 рабочих столов, команды до 3 человек.',
    next: 'Читать дальше',
    log: ['открыть настройки', 'заполнить форму', 'ждёт вас…'],
    date: (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('ru-RU', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).replace(/\s*г\.$/, ''),
  },
} as const;

const postPath = (p: { slug: string; lang: Lang }) => `${base(p.lang)}${p.slug}/`;

/** Reading time: words for English and Russian, characters for Chinese. */
function minutes(lang: Lang, html: string) {
  const plain = html.replace(/<[^>]+>/g, ' ');
  const n = lang === 'zh' ? plain.replace(/\s/g, '').length / 400 : plain.split(/\s+/).filter(Boolean).length / (lang === 'ru' ? 180 : 220);
  return Math.max(1, Math.round(n));
}

function readPosts(): Post[] {
  const posts: Post[] = [];
  for (const file of readdirSync(POSTS).sort()) {
    const m = /^(.+)\.(en|zh|ru)\.md$/.exec(file);
    if (!m) continue;
    const src = readFileSync(join(POSTS, file), 'utf8');
    const { meta, body } = frontMatter(src, `blog/posts/${file}`, ['title', 'description', 'date', 'category', 'cover']);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.date)) throw new Error(`blog/posts/${file}: date must be YYYY-MM-DD`);
    if (!(meta.category in UI.en.cat)) throw new Error(`blog/posts/${file}: category must be ${Object.keys(UI.en.cat).join(' or ')}`);
    if (!(SCENES as readonly string[]).includes(meta.cover)) throw new Error(`blog/posts/${file}: cover must be one of ${SCENES.join(', ')}`);
    if (meta.updated && !/^\d{4}-\d{2}-\d{2}$/.test(meta.updated)) throw new Error(`blog/posts/${file}: updated must be YYYY-MM-DD`);

    const lang = m[2] as Lang;
    const toc: Post['toc'] = [];
    const marked = new Marked({ gfm: true });
    marked.use({
      renderer: {
        heading({ tokens, depth }) {
          const inner = this.parser.parseInline(tokens);
          if (depth !== 2) return `<h${depth}>${inner}</h${depth}>\n`;
          const id = `s${toc.length + 1}`;
          toc.push({ id, text: inner.replace(/<[^>]+>/g, '') });
          return `<h2 id="${id}">${inner}</h2>\n`;
        },
      },
    });
    let html = marked.parse(body) as string;
    if (lang === 'ru') {
      html = typesetRu(html);
      for (const t of toc) t.text = ru2(t.text);
    }
    posts.push({
      slug: m[1],
      lang,
      title: lang === 'ru' ? ru2(meta.title) : meta.title,
      description: lang === 'ru' ? ru2(meta.description) : meta.description,
      date: meta.date,
      category: meta.category as Category,
      updated: meta.updated ?? meta.date,
      cover: meta.cover as Post['cover'],
      minutes: minutes(lang, html),
      toc,
      html,
    });
  }
  // Newest first; on the same day product news leads, then file order.
  return posts.sort((a, b) => b.date.localeCompare(a.date) || Number(b.category === 'launch') - Number(a.category === 'launch'));
}

const logo = (lang: Lang) => `<a class="logo" href="${operator() ? landingPath(lang) : '/'}" aria-label="Tabdoor"><i aria-hidden="true">›</i>Tabdoor</a>`;
const mark = (cls: string) => `<i class="${cls}" aria-hidden="true">›</i>`;
const RSS_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1.4" fill="currentColor"/></svg>`;
/** The cover: the post's illustration on its tint. Sizes: lead (the listing's top post), card, hero (the article) or thumb. */
const cover = (p: Post, size: 'lead' | 'card' | 'hero' | 'thumb') => picture(p.cover, size, size === 'thumb' ? '' : UI[p.lang].cat[p.category]);

type Section = 'blog' | 'pricing' | 'help';

function page(opts: { lang: Lang; path: string; section?: Section; css?: string; title: string; description: string; alternates: { lang: Lang; path: string }[]; site: string; body: string; type: 'article' | 'website'; image?: (typeof SOCIAL)[number]; data?: object }) {
  const ui = UI[opts.lang];
  const hosted = operator() !== null;
  const abs = (p: string) => (opts.site ? opts.site + p : p);
  const fonts = FONTS.filter((f) => opts.lang === 'ru' || !f.ru);
  const fontFaces = fonts.map((f) => `@font-face{font-family:"${f.family}";font-style:normal;font-display:swap;font-weight:${f.weight};src:url(${f.url}) format("woff2-variations");unicode-range:${f.range}}`).join('');
  const preload = fonts.filter((f) => f.family === 'Inter Variable' && f.ru === (opts.lang === 'ru'));
  const langSeg = `<span class="seg" role="group" aria-label="${ui.langs}">${LANGS.map((l) => {
    const a = opts.alternates.find((x) => x.lang === l);
    if (l === opts.lang) return `<b aria-current="true">${LABEL[l]}</b>`;
    return a ? `<a href="${a.path}" hreflang="${TAG[l]}" lang="${TAG[l]}">${LABEL[l]}</a>` : '';
  }).join('')}</span>`;
  const sections: [Section, string, string][] = [['pricing', pricingPath(opts.lang), ui.pricing], ['help', helpPath(opts.lang), ui.help], ['blog', base(opts.lang), ui.blog]];
  // The open-source build has no landing page, prices or blog to link to.
  const links = (header: boolean) =>
    (hosted ? `<a href="${landingPath(opts.lang)}#features">${ui.features}</a><a href="${landingPath(opts.lang)}#speed">${ui.speed}</a>` : '') +
    sections
      .filter(([id]) => hosted || id === 'help')
      .map(([id, path, label]) => `<a href="${path}"${header && opts.section === id ? ' class="on"' : ''}${header && opts.path === path ? ' aria-current="page"' : ''}>${label}</a>`)
      .join('');
  const head = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${esc(opts.title)}</title>`,
    `<meta name="description" content="${esc(opts.description)}">`,
    `<meta name="theme-color" content="#f6f6f3">`,
    `<link rel="icon" href="/icon.svg" type="image/svg+xml">`,
    ...verification(),
    ...preload.map((f) => `<link rel="preload" href="${f.url}" as="font" type="font/woff2" crossorigin>`),
    `<meta property="og:type" content="${opts.type}">`,
    `<meta property="og:title" content="${esc(opts.title)}">`,
    `<meta property="og:description" content="${esc(opts.description)}">`,
    `<meta property="og:site_name" content="Tabdoor">`,
    `<meta property="og:locale" content="${{ en: 'en_US', zh: 'zh_CN', ru: 'ru_RU' }[opts.lang]}">`,
    ...socialImage(opts.image ?? 'launch', opts.site),
    ...(opts.site ? [`<link rel="canonical" href="${abs(opts.path)}">`, `<meta property="og:url" content="${abs(opts.path)}">`] : []),
    ...alternateLinks(opts.alternates, opts.site),
    ...(opts.data ? [jsonLd(opts.data)] : []),
    ...(hosted ? [`<link rel="alternate" type="application/rss+xml" title="${esc(ui.blogTitle)}" href="${base(opts.lang)}feed.xml">`] : []),
    `<style>${fontFaces}\n${['blog.css', ...(opts.css ? [opts.css] : [])].map((f) => readFileSync(join(here, f), 'utf8')).join('\n')}</style>`,
  ];
  return `<!doctype html>
<html lang="${TAG[opts.lang]}">
<head>
${head.join('\n')}
</head>
<body>
<header class="top">
  <div class="wrap">
    ${logo(opts.lang)}
    <nav class="nav" aria-label="${ui.sections}">${links(true)}</nav>
    <div class="actions">
      <a class="btn sm ghost gh" href="${REPO}">★ GitHub</a>
      <a class="btn sm" href="/login">${ui.login}</a>
      <a class="btn sm ink" href="/signup">${ui.signup}</a>
    </div>
  </div>
</header>
${opts.body}
<footer class="wrap foot">
  ${logo(opts.lang)}
  <span>${ui.footer}</span>
  <nav aria-label="${ui.footerLinks}">${links(false)}<a href="${REPO}">GitHub</a>${hosted ? LEGAL_PAGES.map((n) => `<a href="${legalPath(n)}">${ui[n]}</a>`).join('') : ''}</nav>
  ${langSeg}
</footer>
</body>
</html>
`;
}

function listing(lang: Lang, posts: Post[]) {
  const ui = UI[lang];
  const [lead, ...rest] = posts;
  const meta = (p: Post) => `<span class="meta">${ui.date(p.date)} · ${ui.read(p.minutes)}</span>`;
  const leadCard = lead
    ? `<a class="card post lead" data-cat="${lead.category}" href="${postPath(lead)}">${cover(lead, 'lead')}<div class="text">${meta(lead)}<h2 class="h">${lead.title}</h2><p>${lead.description}</p><div class="by"><span class="team">${mark('av')}${ui.team}</span>${ARROW}</div></div></a>`
    : '';
  const cards = rest.map((p) => `<a class="card post" data-cat="${p.category}" href="${postPath(p)}">${cover(p, 'card')}<div class="text">${meta(p)}<h3 class="h">${p.title}</h3><p>${p.description}</p></div></a>`).join('\n');
  const used = (Object.keys(ui.cat) as Category[]).filter((c) => posts.some((p) => p.category === c));
  // Category filter without JavaScript: radio buttons, and :has() hides the rest.
  const filter =
    used.length > 1
      ? `<fieldset class="seg filter"><legend class="sr">${ui.categories}</legend><label><input type="radio" name="cat" value="all" checked><span>${ui.all}</span></label>${used.map((c) => `<label><input type="radio" name="cat" value="${c}"><span>${ui.cat[c]}</span></label>`).join('')}</fieldset>`
      : '';
  return `<main class="index">
<section class="wrap hero">
  <div>
    <span class="kick"><span class="tag yellow">${ui.blog}</span>${ui.kicker}</span>
    <h1 class="h">${ui.h1a}<br><span class="hl">${ui.h1b}</span></h1>
    <p class="lede">${ui.lede}</p>
  </div>
  <div class="tools">${filter}<a class="btn sm" href="${base(lang)}feed.xml">${RSS_ICON}${ui.rss}</a></div>
</section>
<section class="wrap list">
${leadCard}
<div class="grid">
${cards}
<div class="subscribe"><span class="h">${ui.subT}</span><p>${ui.subD}</p><div><a class="btn" href="${base(lang)}feed.xml">${RSS_ICON}${ui.rss}</a><a class="btn" href="${REPO}">${ui.watch}</a></div></div>
</div>
</section>
<section class="wrap">
  <div class="final"><span class="ring" aria-hidden="true"></span><h2 class="h">${ui.finalA}<br>${ui.finalB}</h2><div><a class="btn ink big" href="${landingPath(lang)}#start">${ui.start}</a><a class="btn outline big" href="${REPO}">${ui.github}</a></div></div>
</section>
</main>`;
}

function article(p: Post, next: Post | undefined, site: string) {
  const ui = UI[p.lang];
  const url = (site || '') + postPath(p);
  const toc = p.toc.length ? `<nav class="toc" aria-label="${ui.toc}"><span>${ui.toc}</span>${p.toc.map((t) => `<a href="#${t.id}">${t.text}</a>`).join('')}</nav>` : '<span></span>';
  const shareX = site ? `<a class="btn sm" href="https://x.com/intent/post?url=${encodeURIComponent(url)}&amp;text=${encodeURIComponent(p.title.replace(/ /g, ' '))}">${ui.shareX}</a>` : '';
  const copy = `<button type="button" class="btn sm" onclick="navigator.clipboard.writeText(location.href.split('#')[0]).then(()=>{this.textContent=this.dataset.done})" data-done="${ui.copied}">${ui.copy}</button>`;
  const nextCard = next
    ? `<section class="wrap more"><span class="label">${ui.next}</span><a class="card post row" href="${postPath(next)}">${cover(next, 'thumb')}<div class="text"><span class="tag">${ui.cat[next.category]}</span><span class="h">${next.title}</span><span class="d">${next.description}</span></div>${ARROW}</a></section>`
    : '';
  return `<main class="article">
<section class="wrap head">
  <div>
    <nav class="crumb" aria-label="${ui.crumb}"><a href="${base(p.lang)}">${ui.blog}</a><span aria-hidden="true">/</span><span>${ui.cat[p.category]}</span></nav>
    <h1 class="h">${p.title}</h1>
    <p class="lede">${p.description}</p>
    <div class="by">${mark('av')}<b>${ui.team}</b><span aria-hidden="true">·</span><time datetime="${p.date}">${ui.date(p.date)}</time><span aria-hidden="true">·</span><span>${ui.read(p.minutes)}</span></div>
  </div>
</section>
<section class="wrap">${cover(p, 'hero')}</section>
<div class="wrap cols">
  ${toc}
  <article>
    <div class="prose">${p.html}</div>
    <aside class="cta"><div><span class="h">${ui.ctaT}</span><span>${ui.ctaD}</span></div><a class="btn go big" href="${landingPath(p.lang)}#start">${ui.start}</a></aside>
  </article>
  <aside class="share"><span>${ui.share}</span>${copy}${shareX}</aside>
</div>
${nextCard}
</main>`;
}

/** The post for search engines (schema.org). */
const articleData = (p: Post, site: string) => ({
  '@context': 'https://schema.org',
  '@type': 'BlogPosting',
  headline: p.title.replace(/\u00a0/g, ' '),
  description: p.description.replace(/\u00a0/g, ' '),
  image: `${site}/og/${p.cover}.png`,
  datePublished: p.date,
  dateModified: p.updated,
  inLanguage: TAG[p.lang],
  mainEntityOfPage: site + postPath(p),
  author: { '@type': 'Organization', name: 'Tabdoor', url: `${site}/` },
  publisher: { '@type': 'Organization', name: 'Tabdoor', url: `${site}/`, logo: `${site}/icon-512.png` },
});

/** A legal page (legal/<name>.md) with the operator's details filled in. */
function legalPage(name: string, op: Operator, site: string) {
  const src = readFileSync(join(LEGAL, `${name}.md`), 'utf8');
  const { meta, body: text } = frontMatter(src, `legal/${name}.md`, ['title', 'description', 'updated']);
  const fill: Record<string, string> = {
    name: esc(op.name),
    email: `[${esc(op.email)}](mailto:${esc(op.email)})`,
    country: esc(op.country),
    address: op.address ? `, ${esc(op.address)}` : '',
    site: site ? `[${esc(new URL(site).host)}](${site}/)` : 'this website',
  };
  const md = text.replace(/\{\{(\w+)\}\}/g, (m, k: string) => {
    if (!(k in fill)) throw new Error(`legal/${name}.md: unknown placeholder ${m}`);
    return fill[k];
  });
  const html = new Marked({ gfm: true }).parse(md) as string;
  const ui = UI.en;
  const body = `<main class="article legal">
<section class="wrap head">
  <div>
    <h1 class="h">${esc(meta.title)}</h1>
    <div class="by"><span>${ui.updated}</span><time datetime="${meta.updated}">${ui.date(meta.updated)}</time></div>
  </div>
</section>
<div class="wrap cols">
  <span></span>
  <article><div class="prose">${html}</div></article>
  <span></span>
</div>
</main>`;
  return page({ lang: 'en', path: legalPath(name), title: `${meta.title} · Tabdoor`, description: meta.description, alternates: [{ lang: 'en', path: legalPath(name) }], site, body, type: 'website' });
}

function build(site: string): Map<string, string | Buffer> {
  const out = new Map<string, string | Buffer>();
  const op = operator();
  for (const f of FONTS) out.set(f.url.slice(1), readFileSync(join(modules, f.file)));

  const help = helpPages(LANGS, op !== null, site);
  for (const h of help) {
    const path = helpPath(h.lang, h.topic);
    out.set(`${path.slice(1)}index.html`, page({ lang: h.lang, path, section: 'help', css: 'pages.css', title: h.title.replace(/\u00a0/g, ' '), description: h.description.replace(/\u00a0/g, ' '), alternates: LANGS.map((l) => ({ lang: l, path: helpPath(l, h.topic) })), site, body: h.body, type: 'website', image: 'help' }));
  }
  if (!op) return out;

  const posts = readPosts();
  for (const lang of LANGS) {
    const path = pricingPath(lang);
    out.set(`${path.slice(1)}index.html`, page({ lang, path, section: 'pricing', css: 'pages.css', ...pricingMeta(lang), alternates: LANGS.map((l) => ({ lang: l, path: pricingPath(l) })), site, body: pricingBody(lang), type: 'website', image: 'pricing' }));
  }
  for (const n of LEGAL_PAGES) out.set(`${legalPath(n).slice(1)}index.html`, legalPage(n, op, site));

  for (const p of posts) {
    const alternates = posts.filter((q) => q.slug === p.slug).map((q) => ({ lang: q.lang, path: postPath(q) }));
    const mine = posts.filter((q) => q.lang === p.lang);
    const i = mine.indexOf(p);
    const next = mine[i + 1] ?? (i > 0 ? mine[0] : undefined);
    out.set(`${postPath(p).slice(1)}index.html`, page({ lang: p.lang, path: postPath(p), section: 'blog', title: `${p.title.replace(/ /g, ' ')} · Tabdoor`, description: p.description.replace(/ /g, ' '), alternates, site, body: article(p, next, site), type: 'article', image: p.cover, data: site ? articleData(p, site) : undefined }));
  }

  for (const lang of LANGS) {
    const ui = UI[lang];
    const mine = posts.filter((p) => p.lang === lang);
    out.set(`${base(lang).slice(1)}index.html`, page({ lang, path: base(lang), section: 'blog', title: ui.blogTitle, description: ui.lede, alternates: LANGS.map((l) => ({ lang: l, path: base(l) })), site, body: listing(lang, mine), type: 'website' }));

    const link = (p: string) => (site ? site + p : p);
    const items = mine
      .map((p) => `<item><title>${esc(p.title)}</title><link>${link(postPath(p))}</link><guid>${link(postPath(p))}</guid><pubDate>${new Date(`${p.date}T00:00:00Z`).toUTCString()}</pubDate><description>${esc(p.description)}</description></item>`)
      .join('');
    out.set(`${base(lang).slice(1)}feed.xml`, `<?xml version="1.0" encoding="utf-8"?>\n<rss version="2.0"><channel><title>${esc(ui.blogTitle)}</title><link>${link(base(lang))}</link><description>${esc(ui.lede)}</description><language>${{ en: 'en', zh: 'zh-cn', ru: 'ru' }[lang]}</language>${items}</channel></rss>\n`);
  }

  if (site) {
    const urls = [...LANGS.map(landingPath), ...LANGS.map(pricingPath), ...help.map((h) => helpPath(h.lang, h.topic)), ...LANGS.map(base), ...posts.map(postPath), ...LEGAL_PAGES.map(legalPath)];
    // Only where the date is known: search engines stop trusting a lastmod that changes with every build.
    const updated = new Map(posts.map((p) => [postPath(p), p.updated]));
    out.set('sitemap.xml', `<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${site}${u}</loc>${updated.has(u) ? `<lastmod>${updated.get(u)}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>\n`);
    out.set('robots.txt', `User-agent: *\nDisallow: /api/\nDisallow: /c/\nDisallow: /s/\nDisallow: /invite/\nSitemap: ${site}/sitemap.xml\n`);
  }
  const indexNow = env('RDESK_INDEXNOW_KEY');
  if (indexNow) {
    if (!/^[A-Za-z0-9-]{8,128}$/.test(indexNow)) throw new Error('RDESK_INDEXNOW_KEY: 8 to 128 letters, digits or dashes');
    out.set(`${indexNow}.txt`, indexNow);
  }
  return out;
}

export function blog(): Plugin {
  const site = (process.env.RDESK_SITE_URL ?? '').replace(/\/+$/, '');
  return {
    name: 'rdesk-blog',
    // A hosted build (src/lib/hosted.ts): the landing page, prices and links to the legal pages.
    config: () => ({ define: { __RDESK_HOSTED__: JSON.stringify(operator() !== null), __RDESK_SITE_URL__: JSON.stringify(site) } }),
    configureServer(server) {
      server.watcher.add(here);
      server.watcher.add(LEGAL);
      server.watcher.add(HELP);
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        if (!/^\/legal\/|^\/((zh|ru)\/)?(blog|pricing|help)(\/|$)|^\/[A-Za-z0-9-]+\.txt$|^\/(sitemap\.xml|robots\.txt)$/.test(path)) return next();
        const files = build(site);
        const key = /\.\w+$/.test(path) ? path.slice(1) : `${path.slice(1).replace(/\/$/, '')}/index.html`;
        const body = files.get(key);
        if (!body) return next();
        res.setHeader('content-type', key.endsWith('.html') ? 'text/html; charset=utf-8' : key.endsWith('.xml') ? 'application/xml; charset=utf-8' : key.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'font/woff2');
        res.end(body);
      });
    },
    transformIndexHtml(html) {
      const tags = verification();
      return tags.length ? html.replace('</head>', `    ${tags.join('\n    ')}\n  </head>`) : html;
    },
    generateBundle() {
      for (const [fileName, source] of build(site)) this.emitFile({ type: 'asset', fileName, source });
    },
  };
}
