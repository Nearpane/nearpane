// The dashboard's `t`: its tables in ./locales, for the current language.

import { getLang, translator, useCurrentLang, type Vars } from './i18n';
import { EN, type Key } from './locales/en';
import { RU } from './locales/ru';
import { ZH } from './locales/zh';

const OTHERS = { zh: ZH, ru: RU };

export type { Key };

/** Outside components (formatting, toasts): the language in use now. */
export const tr = (k: Key, vars?: Vars) => translator(EN, OTHERS, getLang())(k, vars);

/** In components: re-renders when the language changes. */
export function useT() {
  return translator(EN, OTHERS, useCurrentLang());
}
