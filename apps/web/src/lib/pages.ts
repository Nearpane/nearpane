// Addresses of the static pages (blog/plugin.ts): plain links, not app routes,
// so they need a full page load (<a href>, not <Link>).

import type { Lang } from '@/lib/i18n';

const local = (lang: Lang, path: string) => (lang === 'en' ? path : `/${lang}${path}`);

/** The help center, or one topic (with an article's anchor, e.g. "troubleshooting/#messages"). */
export const helpPage = (lang: Lang, topic = '') => local(lang, `/help/${topic}`);
/** Hosted builds only. */
export const pricingPage = (lang: Lang) => local(lang, '/pricing/');
/** Hosted builds only. */
export const blogPage = (lang: Lang) => local(lang, '/blog/');
