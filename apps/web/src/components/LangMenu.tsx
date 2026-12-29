import { ChevronDown, Globe } from 'lucide-react';
import { cn } from 'cn';
import { type Lang, LANG_LABEL, LANG_NAME, LANG_TAG, LANGS } from '@/lib/i18n';

/** The current language, with the system's own menu behind it. For page headers and footers; settings show every choice (LangSwitch). */
export function LangMenu({ lang, onChange, label, className }: { lang: Lang; onChange: (l: Lang) => void; label: string; className?: string }) {
  return (
    <label
      className={cn(
        'relative inline-flex min-h-11 items-center gap-1.5 rounded-[10px] px-2.5 text-sm font-semibold whitespace-nowrap text-ink hover:bg-surface-sunken has-focus-visible:ring-3 has-focus-visible:ring-ring',
        className,
      )}
    >
      <Globe size={18} strokeWidth={2.2} aria-hidden />
      <span aria-hidden>{LANG_LABEL[lang]}</span>
      <ChevronDown size={14} strokeWidth={2.6} aria-hidden />
      {/* Invisible, on top of the label. 16px: iOS zooms the page in on anything smaller. */}
      <select
        className="absolute inset-0 size-full cursor-pointer bg-surface text-base text-ink opacity-0"
        aria-label={label}
        value={lang}
        onChange={(e) => onChange(e.target.value as Lang)}
      >
        {LANGS.map((l) => (
          <option key={l} value={l} lang={LANG_TAG[l]}>
            {LANG_NAME[l]}
          </option>
        ))}
      </select>
    </label>
  );
}
