// The app in English, Chinese and Russian. The public pages (landing, log in,
// sign up, email links) each keep their own strings: an English table that
// defines the keys, and partial tables for the others (missing keys fall back
// to English). The dashboard's strings are in ./locales, complete for every
// language. One language for the whole app: switching it anywhere re-renders
// every page that uses `useLang` or `useT`.

import { Fragment, type ReactNode, useSyncExternalStore } from 'react';

export const LANGS = ['en', 'zh', 'ru'] as const;
export type Lang = (typeof LANGS)[number];

/** Labels for the language switch, each in its own language. */
export const LANG_LABEL: Record<Lang, string> = { en: 'EN', zh: '中文', ru: 'RU' };
/** The `lang` attribute for each. */
export const LANG_TAG: Record<Lang, string> = { en: 'en', zh: 'zh-CN', ru: 'ru' };
/** Full names for menus, each in its own language. */
export const LANG_NAME: Record<Lang, string> = { en: 'English', zh: '简体中文', ru: 'Русский' };

const KEY = 'rdesk.lang';
const isLang = (v: unknown): v is Lang => typeof v === 'string' && (LANGS as readonly string[]).includes(v);

/** The landing page's language when its address has one: /zh/ and /ru/ (English is at /). */
export function pathLang(path: string): Lang | null {
  const m = /^\/(zh|ru)\/?$/.exec(path);
  return m ? (m[1] as Lang) : null;
}

/** The landing page's address in a language. */
export const landingPath = (lang: Lang) => (lang === 'en' ? '/' : `/${lang}/`);

/** The address's own language, then ?lang=, then the last choice, then the browser's languages, then English. */
export function initialLang(): Lang {
  const p = pathLang(location.pathname);
  if (p) return p;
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

let current: Lang | null = null;
const listeners = new Set<() => void>();

/** The language in use now (for code outside React, e.g. formatting). */
export function getLang(): Lang {
  if (!current) {
    current = initialLang();
    document.documentElement.lang = LANG_TAG[current];
  }
  return current;
}

/** For rendering without a browser (src/prerender.tsx), where there's nothing to detect. */
export function presetLang(lang: Lang) {
  current = lang;
}

/** Switch the whole app, and remember the choice unless told not to. */
export function setLang(lang: Lang, remember = true) {
  current = lang;
  try {
    if (remember) localStorage.setItem(KEY, lang);
  } catch {
    // storage blocked
  }
  document.documentElement.lang = LANG_TAG[lang];
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The current language; re-renders when it changes. */
export const useCurrentLang = () => useSyncExternalStore(subscribe, getLang, getLang);

export type Vars = Record<string, string | number>;
export type Translate<K extends string> = (k: K, vars?: Vars) => string;

// Plural forms are written "one|other" in English, a single form in Chinese,
// and "one|few|many" in Russian; `{n}` picks the form.
const PLURAL_INDEX: Record<Lang, Partial<Record<Intl.LDMLPluralRule, number>>> = {
  en: { one: 0 },
  zh: {},
  ru: { one: 0, few: 1, many: 2, other: 2 },
};
const rules = new Map<Lang, Intl.PluralRules>();

/** Fill `{name}`s, and pick the plural form for `{n}`. */
export function fill(lang: Lang, template: string, vars?: Vars): string {
  let s = template;
  if (vars && typeof vars.n === 'number' && s.includes('|')) {
    const forms = s.split('|');
    if (!rules.has(lang)) rules.set(lang, new Intl.PluralRules(LANG_TAG[lang]));
    const i = PLURAL_INDEX[lang][rules.get(lang)!.select(vars.n)] ?? forms.length - 1;
    s = forms[Math.min(i, forms.length - 1)];
  }
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** `t` for a set of tables: the current language's, else English. */
export function translator<K extends string>(en: Record<K, string>, others: Partial<Record<Exclude<Lang, 'en'>, Partial<Record<K, string>>>>, lang: Lang): Translate<K> {
  return (k, vars) => fill(lang, (lang === 'en' ? undefined : others[lang]?.[k]) ?? en[k], vars);
}

/** The current language (remembered), and `t` for a page's tables. */
export function useLang<K extends string>(en: Record<K, string>, others: Partial<Record<Exclude<Lang, 'en'>, Partial<Record<K, string>>>>) {
  const lang = useCurrentLang();
  return { lang, setLang, t: translator(en, others, lang) };
}

/** "Hello {name}" with {name} replaced by text or elements. */
export function fmt(template: string, vars: Record<string, ReactNode>): ReactNode[] {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const m = part.match(/^\{(\w+)\}$/);
    return m && m[1] in vars ? <Fragment key={i}>{vars[m[1]]}</Fragment> : part;
  });
}
