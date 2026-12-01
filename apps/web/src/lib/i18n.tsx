// The public pages (landing, log in, sign up, email links) in English, Chinese
// and Russian. Each page keeps its own strings: an English table that defines
// the keys, and partial tables for the others (missing keys fall back to
// English). The dashboard is English only for now.

import { Fragment, type ReactNode, useEffect, useState } from 'react';

export const LANGS = ['en', 'zh', 'ru'] as const;
export type Lang = (typeof LANGS)[number];

/** Labels for the language switch, each in its own language. */
export const LANG_LABEL: Record<Lang, string> = { en: 'EN', zh: '中文', ru: 'RU' };
/** The `lang` attribute for each. */
export const LANG_TAG: Record<Lang, string> = { en: 'en', zh: 'zh-CN', ru: 'ru' };

const KEY = 'rdesk.lang';
const isLang = (v: unknown): v is Lang => typeof v === 'string' && (LANGS as readonly string[]).includes(v);

/** ?lang=, then the last choice, then the browser's languages, then English. */
export function initialLang(): Lang {
  const q = new URLSearchParams(location.search).get('lang');
  if (isLang(q)) return q;
  try {
    const saved = localStorage.getItem(KEY);
    if (isLang(saved)) return saved;
  } catch {
    // storage blocked
  }
  for (const l of navigator.languages ?? [navigator.language]) {
    const base = l.toLowerCase().split('-')[0];
    if (isLang(base)) return base;
  }
  return 'en';
}

export type Translate<K extends string> = (k: K) => string;

/** The current language (remembered), and `t` for a page's tables. */
export function useLang<K extends string>(en: Record<K, string>, others: Partial<Record<Exclude<Lang, 'en'>, Partial<Record<K, string>>>>) {
  const [lang, setLang] = useState<Lang>(initialLang);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, lang);
    } catch {
      // storage blocked
    }
    document.documentElement.lang = LANG_TAG[lang];
  }, [lang]);
  const t: Translate<K> = (k) => (lang === 'en' ? en[k] : (others[lang]?.[k] ?? en[k]));
  return { lang, setLang, t };
}

/** "Hello {name}" with {name} replaced by text or elements. */
export function fmt(template: string, vars: Record<string, ReactNode>): ReactNode[] {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const m = part.match(/^\{(\w+)\}$/);
    return m && m[1] in vars ? <Fragment key={i}>{vars[m[1]]}</Fragment> : part;
  });
}
