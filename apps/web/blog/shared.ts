// What the static pages have in common: the blog (plugin.ts), the pricing page
// (pricing.ts) and the help center (help.ts).

import { art, TINT, type Scene } from './art.ts';

export type Lang = 'en' | 'zh' | 'ru';
export const LANGS: Lang[] = ['en', 'zh', 'ru'];

export const REPO = 'https://github.com/Nearpane/nearpane';

/** A page's address in a language: /help/, /zh/help/, /ru/help/. */
export const localPath = (lang: Lang, path: string) => (lang === 'en' ? path : `/${lang}${path}`);
export const blogPath = (lang: Lang) => localPath(lang, '/blog/');
export const pricingPath = (lang: Lang) => localPath(lang, '/pricing/');
export const helpPath = (lang: Lang, topic?: string) => localPath(lang, topic ? `/help/${topic}/` : '/help/');

// Russian typesetting, as on the landing page: one- and two-letter words and
// numbers stay with the next word, and a dash never starts a line. Only text
// outside tags and code is touched.
const ruWords = (s: string) => s.replace(/(^|[\s(«„])([а-яёА-ЯЁ]{1,2}|\d+) (?=\S)/g, '$1$2\u00a0').replace(/ —/g, '\u00a0—');
export const ru2 = (s: string) => ruWords(ruWords(s));
export function typesetRu(html: string) {
  return html
    .split(/(<pre[\s\S]*?<\/pre>|<code>[\s\S]*?<\/code>|<[^>]+>)/)
    .map((part, i) => (i % 2 ? part : ru2(part)))
    .join('');
}

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const ARROW = `<span class="arrow" aria-hidden="true">→</span>`;

/** A scene on its tint, as on the blog's covers. Sizes: lead, card, hero or thumb. */
export const picture = (scene: Scene, size: 'lead' | 'card' | 'hero' | 'thumb', tag = '') =>
  `<div class="cover ${size}" style="background:${TINT[scene]}" aria-hidden="true">${tag && `<span class="tag">${tag}</span>`}${art(scene)}</div>`;

/** A front matter block and the text after it. Throws unless every key in `need` is set. */
export function frontMatter(src: string, file: string, need: string[]) {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (!fm) throw new Error(`${file}: no front matter`);
  const meta: Record<string, string> = Object.fromEntries(
    fm[1].split('\n').map((line) => {
      const i = line.indexOf(':');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }),
  );
  for (const k of need) if (!meta[k]) throw new Error(`${file}: no ${k}`);
  return { meta, body: src.slice(fm[0].length) };
}
