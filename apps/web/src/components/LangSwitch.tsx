import { LANG_LABEL, LANGS, type Lang } from '@/lib/i18n';

/** EN · 中文 · RU, for the public pages. */
export function LangSwitch({ lang, onChange }: { lang: Lang; onChange: (l: Lang) => void }) {
  return (
    <div role="group" aria-label="Language" className="flex border-2 border-ink">
      {LANGS.map((l) => (
        <button
          key={l}
          type="button"
          aria-pressed={lang === l}
          onClick={() => onChange(l)}
          className={`px-2 py-1 text-xs font-bold ${lang === l ? 'bg-ink text-canvas' : 'text-ink-muted hover:text-ink'}`}
        >
          {LANG_LABEL[l]}
        </button>
      ))}
    </div>
  );
}
