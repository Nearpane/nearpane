// Small formatting helpers for the dashboard, in the current language.

import { getLang, LANG_TAG } from './i18n';
import { tr } from './t';

export function ago(iso: string | Date) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return tr('fmt.justNow');
  if (s < 3600) return tr('fmt.minAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return tr('fmt.hAgo', { n: Math.floor(s / 3600) });
  return tr('fmt.dAgo', { n: Math.floor(s / 86400) });
}

/** "2 h 5 min", "40 s" */
export function duration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return tr('fmt.s', { n: s });
  const m = Math.floor(s / 60);
  if (m < 60) return tr('fmt.min', { n: m });
  const h = Math.floor(m / 60);
  if (h < 48) return tr('fmt.hMin', { h, m: m % 60 });
  return tr('fmt.dH', { d: Math.floor(h / 24), h: h % 24 });
}

export const since = (iso: string, until: string | Date = new Date()) => duration((new Date(until).getTime() - new Date(iso).getTime()) / 1000);

export function bytes(n?: number) {
  if (n === undefined) return '—';
  const units = tr('fmt.units').split(',');
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = v >= 10 || i === 0 ? 0 : 1;
  const num = new Intl.NumberFormat(LANG_TAG[getLang()], { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
  return `${num} ${units[i]}`;
}

export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(LANG_TAG[getLang()], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** "Chrome on Windows" from a user agent string. */
export function browser(ua: string) {
  if (!ua) return tr('fmt.unknownBrowser');
  const name = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : ua.split(/[/ ]/)[0];
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Mac OS X/.test(ua)
        ? 'macOS'
        : /Android/.test(ua)
          ? 'Android'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : '';
  return os ? tr('fmt.browserOn', { browser: name, os }) : name;
}

/** Who a session was: the account, the share link, or the connect link. */
export function who(c: { email: string | null; via: string | null; share: string | null }) {
  if (c.via === 'share') return tr('fmt.shareLink', { name: c.share ?? '?' });
  if (c.email && c.via === 'pass') return c.email;
  if (c.email) return tr('fmt.viaConnectLink', { email: c.email });
  return tr('fmt.connectLink');
}
