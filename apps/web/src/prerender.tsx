// The landing page as HTML, for prerender.ts. Runs in Node at build time, and
// isn't part of the app's bundle.

import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router';
import { landingPath, type Lang, presetLang, translator } from '@/lib/i18n';
import Landing from '@/pages/Landing';
import { EN, RU, ZH } from '@/pages/landing-text';

export function render(lang: Lang) {
  presetLang(lang);
  const t = translator(EN, { zh: ZH, ru: RU }, lang);
  const text = (k: 'doc.title' | 'doc.desc') => t(k).replace(/\u00a0/g, ' ');
  const html = renderToString(
    <StaticRouter location={landingPath(lang)}>
      <Landing />
    </StaticRouter>,
  );
  return { html, title: text('doc.title'), description: text('doc.desc') };
}
