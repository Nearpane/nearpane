import { LANG_LABEL, LANGS, type Lang } from '@/lib/i18n';

/** EN · 中文 · RU side by side, for settings. */
export function LangSwitch({ lang, onChange }: { lang: Lang; onChange: (l: Lang) => void }) {
  return (
    <div role="group" aria-label="Language" className="flex gap-0.5 rounded-[9px] bg-[#ececE7] p-[3px] dark:bg-muted">
      {LANGS.map((l) => (
        <button
          key={l}
          type="button"
          aria-pressed={lang === l}
          onClick={() => onChange(l)}
          className={`rounded-md px-2 py-1 text-xs font-semibold ${lang === l ? 'bg-surface text-ink shadow-[0_1px_2px_rgba(11,11,12,0.1)]' : 'text-ink-muted hover:text-ink'}`}
        >
          {LANG_LABEL[l]}
        </button>
      ))}
    </div>
  );
}
