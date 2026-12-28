// The help center: Markdown in help/, one file per topic and language, built
// into static pages like the blog's, with the same illustrations.
//
//   help/<topic>.en.md  ->  /help/<topic>/
//   help/<topic>.zh.md  ->  /zh/help/<topic>/
//   help/<topic>.ru.md  ->  /ru/help/<topic>/
//
// /help/, /zh/help/ and /ru/help/ list the topics and search every article.
// Unlike the blog, the help center is in every build: self-hosted services
// need it too.
//
// Each file has `title` and `description` front matter; its articles are
// `## Heading {#id}`. The ids are stable anchors, the same in every language:
// links to /help#<id>, from when this was one page, are sent on to their topic.
//
// In the text:
//   {{host}}, {{signal}}   the service's address (example.com, wss://example.com)
//   {{#hosted}}…{{/hosted}}   only on a hosted build (plans, prices)
//   {{#selfhosted}}…{{/selfhosted}}   only on the plain open-source build

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import type { Scene } from './art.ts';
import { ARROW, esc, frontMatter, helpPath, type Lang, picture, pricingPath, REPO, ru2, typesetRu } from './shared.ts';

export const HELP = fileURLToPath(new URL('../help', import.meta.url));

/** The topics in reading order, each with its illustration. */
const TOPICS: { id: string; art: Scene }[] = [
  { id: 'start', art: 'start' },
  { id: 'install', art: 'install' },
  { id: 'connect', art: 'connect' },
  { id: 'using', art: 'use' },
  { id: 'manage', art: 'manage' },
  { id: 'security', art: 'secure' },
  { id: 'troubleshooting', art: 'fix' },
];

/** Anchors of the old one-page help center that have another name now. */
const MOVED: Record<string, [topic: string, id: string]> = {
  settings: ['manage', 'desktop-settings'],
  teams: ['manage', 'workspaces'],
  reference: ['install', 'commands'],
  'one-viewer': ['connect', 'several-viewers'],
  limits: ['start', 'requirements'],
};

const UI = {
  en: {
    title: 'Tabdoor help center', kick: 'Help', kicker: 'Guides and fixes', h1a: 'How can we', h1b: 'help?',
    lede: 'Install the agent, connect to your desktop, and fix what gets in the way.',
    search: 'Search help', ph: 'Try “offline”, “clipboard” or “Mac”', none: 'Nothing matches. Try another word, or browse the topics below.',
    stuckT: 'Still stuck?', stuckD: 'Tell us what you tried and what you saw. Bugs and questions are both welcome.', ask: 'Ask on GitHub',
    crumb: 'Where you are', toc: 'On this page', topics: 'All topics', next: 'Up next', copy: 'Copy', copied: 'Copied', pricing: 'See plans and prices',
  },
  zh: {
    title: 'Tabdoor 帮助中心', kick: '帮助', kicker: '使用指南与问题排查', h1a: '需要什么', h1b: '帮助？',
    lede: '安装 agent，连上桌面，遇到问题时把它解决掉。',
    search: '搜索帮助', ph: '试试“离线”“剪贴板”或“Mac”', none: '没有找到。换个词试试，或者看看下面的主题。',
    stuckT: '还是没解决？', stuckD: '告诉我们你试过什么、看到了什么。报告问题和提问都欢迎。', ask: '去 GitHub 提问',
    crumb: '位置', toc: '本页内容', topics: '所有主题', next: '接着看', copy: '复制', copied: '已复制', pricing: '查看套餐和价格',
  },
  ru: {
    title: 'Справочный центр Tabdoor', kick: 'Помощь', kicker: 'Руководства и решения', h1a: 'Чем вам', h1b: 'помочь?',
    lede: 'Установите агент, подключитесь к рабочему столу и устраните то, что мешает.',
    search: 'Поиск по справке', ph: 'Например, «не в сети», «буфер» или «Mac»', none: 'Ничего не найдено. Попробуйте другое слово или выберите тему ниже.',
    stuckT: 'Не получилось?', stuckD: 'Расскажите, что вы пробовали и что увидели. Пишите и об ошибках, и с вопросами.', ask: 'Спросить на GitHub',
    crumb: 'Где вы', toc: 'На этой странице', topics: 'Все темы', next: 'Дальше', copy: 'Копировать', copied: 'Скопировано', pricing: 'Тарифы и цены',
  },
} as const;

interface Topic {
  id: string;
  lang: Lang;
  art: Scene;
  title: string;
  description: string;
  html: string;
  articles: { id: string; title: string; text: string }[];
}

const plain = (html: string) =>
  html.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

function readTopic(t: (typeof TOPICS)[number], lang: Lang, hosted: boolean, site: string): Topic {
  const file = `${t.id}.${lang}.md`;
  const { meta, body } = frontMatter(readFileSync(join(HELP, file), 'utf8'), `help/${file}`, ['title', 'description']);
  const md = body
    .replace(/\{\{#hosted\}\}([\s\S]*?)\{\{\/hosted\}\}/g, hosted ? '$1' : '')
    .replace(/\{\{#selfhosted\}\}([\s\S]*?)\{\{\/selfhosted\}\}/g, hosted ? '' : '$1');
  const heads: { id: string; title: string }[] = [];
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        if (depth !== 2) return `<h${depth}>${inner}</h${depth}>\n`;
        const m = /^(.*?)\s*\{#([a-z0-9-]+)\}$/.exec(inner);
        if (!m) throw new Error(`help/${file}: "## ${inner}" needs an {#id}`);
        heads.push({ id: m[2], title: plain(m[1]) });
        return `<h2 id="${m[2]}"><a href="#${m[2]}">${m[1]}</a></h2>\n`;
      },
    },
  });
  let html = marked.parse(md) as string;
  if (lang === 'ru') html = typesetRu(html);
  // The real address, filled in by the page's script where the build doesn't know it.
  const host = site ? new URL(site).host : 'rdesk.example.com';
  html = html.replaceAll('{{host}}', `<span data-host>${esc(host)}</span>`).replaceAll('{{signal}}', `<span data-signal>wss://${esc(host)}</span>`);
  const left = /\{\{[^}]*\}\}/.exec(html);
  if (left) throw new Error(`help/${file}: unknown placeholder ${left[0]}`);
  const parts = html.split(/<h2 id="[^"]+">[\s\S]*?<\/h2>/);
  const set = (s: string) => (lang === 'ru' ? ru2(s) : s);
  return {
    ...t,
    lang,
    title: set(meta.title),
    description: set(meta.description),
    html,
    articles: heads.map((h, i) => ({ id: h.id, title: h.title, text: plain(parts[i + 1]) })),
  };
}

/** Links between articles are checked, so a renamed id can't leave a dead one. */
function checkLinks(topics: Topic[]) {
  for (const t of topics) {
    for (const [, href] of t.html.matchAll(/href="([^"]*#[^"]+|\/(?:(?:zh|ru)\/)?help\/[^"]*)"/g)) {
      const [path, id] = href.split('#');
      const to = path ? topics.find((x) => helpPath(x.lang, x.id) === path) : t;
      if (path.startsWith('http')) continue;
      if (!to || (id && !to.articles.some((a) => a.id === id))) throw new Error(`help/${t.id}.${t.lang}.md: dead link ${href}`);
    }
  }
}

/** JSON for a <script>: no "</script>" can end it early. */
const inline = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

function indexBody(lang: Lang, topics: Topic[], hosted: boolean) {
  const ui = UI[lang];
  const cards = topics
    .map(
      (t) => `<div class="card post topic">${picture(t.art, 'card')}<div class="text"><h2 class="h"><a href="${helpPath(lang, t.id)}">${t.title}</a></h2><p>${t.description}</p>
<ul>${t.articles.slice(0, 4).map((a) => `<li><a href="${helpPath(lang, t.id)}#${a.id}">${esc(a.title)}</a></li>`).join('')}</ul></div></div>`,
    )
    .join('\n');
  // Every anchor of the old single page, by the topic that has it now.
  const anchors: Record<string, string> = {};
  for (const t of topics) for (const a of t.articles) anchors[a.id] = `${helpPath(lang, t.id)}#${a.id}`;
  for (const t of topics) anchors[t.id] = helpPath(lang, t.id);
  for (const [old, [topic, id]] of Object.entries(MOVED)) anchors[old] = `${helpPath(lang, topic)}#${id}`;
  const docs = topics.flatMap((t) => t.articles.map((a) => ({ u: `${helpPath(lang, t.id)}#${a.id}`, s: t.title, t: a.title, x: a.text })));
  return `<script>{const to=${inline(anchors)}[location.hash.slice(1)];if(to)location.replace(to)}</script>
<main class="index help">
<section class="wrap split">
  <div>
    <span class="kick"><span class="tag yellow">${ui.kick}</span>${ui.kicker}</span>
    <h1 class="h">${ui.h1a} <span class="hl">${ui.h1b}</span></h1>
    <p class="lede">${ui.lede}</p>
    <search class="find"><input type="search" id="q" placeholder="${ui.ph}" aria-label="${ui.search}" autocomplete="off" aria-controls="found"><kbd aria-hidden="true">/</kbd></search>
  </div>
  ${picture('help', 'lead')}
</section>
<section class="wrap found" id="found" aria-live="polite" hidden></section>
<section class="wrap topics">
${cards}
<div class="subscribe"><h2 class="h">${ui.stuckT}</h2><p>${ui.stuckD}</p><div><a class="btn" href="${REPO}/issues">${ui.ask}</a>${hosted ? `<a class="btn" href="${pricingPath(lang)}">${ui.pricing}</a>` : ''}</div></div>
</section>
</main>
<script>{
const docs=${inline(docs)},none=${inline(ui.none)},q=document.getElementById('q'),out=document.getElementById('found');
const low=s=>s.toLowerCase().replace(/\\u00a0/g,' ');
for(const d of docs){d.lt=low(d.t);d.l=low(d.s+' '+d.t+' '+d.x)}
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;e.textContent=text;return e};
const run=()=>{
  const words=low(q.value).split(/\\s+/).filter(Boolean);
  out.hidden=!words.length;out.replaceChildren();if(!words.length)return;
  const score=d=>words.filter(w=>d.lt.includes(w)).length;
  const hits=docs.filter(d=>words.every(w=>d.l.includes(w))).sort((a,b)=>score(b)-score(a)).slice(0,8);
  if(!hits.length)return void out.append(el('p','',none));
  for(const d of hits){
    const a=el('a','card hit','');a.href=d.u;
    const i=Math.max(0,low(d.x).indexOf(words[0])-40);
    a.append(el('span','tag',d.s),el('b','',d.t),el('p','',(i?'…':'')+d.x.slice(i,i+150)+(d.x.length>i+150?'…':'')));out.append(a)}
};
q.addEventListener('input',run);
q.addEventListener('keydown',e=>{if(e.key==='Enter')out.querySelector('a')?.click();if(e.key==='Escape'){q.value='';run()}});
addEventListener('keydown',e=>{if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&document.activeElement!==q){e.preventDefault();q.focus()}});
run();
}</script>`;
}

function topicBody(t: Topic, topics: Topic[]) {
  const ui = UI[t.lang];
  const next = topics[(topics.indexOf(t) + 1) % topics.length];
  return `<main class="article help">
<section class="wrap head">
  <div>
    <nav class="crumb" aria-label="${ui.crumb}"><a href="${helpPath(t.lang)}">${ui.title}</a><span aria-hidden="true">/</span><span>${t.title}</span></nav>
    <h1 class="h">${t.title}</h1>
    <p class="lede">${t.description}</p>
  </div>
</section>
<section class="wrap">${picture(t.art, 'hero')}</section>
<div class="wrap cols">
  <nav class="toc" aria-label="${ui.toc}"><span>${ui.toc}</span>${t.articles.map((a) => `<a href="#${a.id}">${esc(a.title)}</a>`).join('')}</nav>
  <article><div class="prose">${t.html}</div></article>
  <nav class="toc" aria-label="${ui.topics}"><span>${ui.topics}</span>${topics.map((x) => `<a href="${helpPath(x.lang, x.id)}"${x === t ? ' class="on" aria-current="page"' : ''}>${x.title}</a>`).join('')}</nav>
</div>
<section class="wrap more"><span class="label">${ui.next}</span><a class="card post row" href="${helpPath(next.lang, next.id)}">${picture(next.art, 'thumb')}<div class="text"><span class="h">${next.title}</span><span class="d">${next.description}</span></div>${ARROW}</a></section>
</main>
<script>{
for(const e of document.querySelectorAll('[data-host]'))e.textContent=location.host;
for(const e of document.querySelectorAll('[data-signal]'))e.textContent=(location.protocol==='https:'?'wss://':'ws://')+location.host;
for(const pre of document.querySelectorAll('.prose pre')){
  const box=document.createElement('div'),b=document.createElement('button');box.className='cmd';b.type='button';b.textContent=${inline(ui.copy)};
  b.onclick=()=>navigator.clipboard.writeText(pre.textContent.trim()).then(()=>{b.textContent=${inline(ui.copied)};setTimeout(()=>b.textContent=${inline(ui.copy)},1500)});
  pre.replaceWith(box);box.append(pre,b)}
}</script>`;
}

export interface HelpPage {
  lang: Lang;
  /** The topic; none for the index. */
  topic?: string;
  title: string;
  description: string;
  body: string;
}

/** Every page of the help center, in every language. */
export function helpPages(langs: readonly Lang[], hosted: boolean, site: string): HelpPage[] {
  const all = langs.map((lang) => TOPICS.map((t) => readTopic(t, lang, hosted, site)));
  checkLinks(all.flat());
  const ids = (ts: Topic[]) => ts.map((t) => `${t.id}: ${t.articles.map((a) => a.id).join(' ')}`).join('\n');
  langs.forEach((lang, i) => {
    if (ids(all[i]) !== ids(all[0])) throw new Error(`help/*.${lang}.md: the article ids differ from ${langs[0]}`);
  });
  return langs.flatMap((lang, i) => {
    const ui = UI[lang];
    return [
      { lang, title: ui.title, description: ui.lede, body: indexBody(lang, all[i], hosted) },
      ...all[i].map((t) => ({ lang, topic: t.id, title: `${t.title} · ${ui.title}`, description: t.description, body: topicBody(t, all[i]) })),
    ];
  });
}
