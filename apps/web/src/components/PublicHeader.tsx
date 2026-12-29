import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router';
import { LangMenu } from '@/components/LangMenu';
import { Logo } from '@/components/Logo';
import { type Lang, useLang } from '@/lib/i18n';

/** Top of the log-in, sign-up and email pages: the way back, as an arrow and the logo in one link, and the language. */
export function PublicHeader({ lang, setLang, back }: { lang: Lang; setLang: (l: Lang) => void; back?: { to: string; label: string } }) {
  const { t } = useLang({ lang: 'Language' }, { zh: { lang: '语言' }, ru: { lang: 'Язык' } });
  return (
    <header className="flex min-h-11 items-center justify-between gap-4">
      {back ? (
        <Link to={back.to} aria-label={back.label} title={back.label} className="group -ml-2 inline-flex min-h-11 items-center gap-2 rounded-[10px] pr-3 pl-2 hover:bg-surface-sunken">
          <ArrowLeft size={20} strokeWidth={2.4} className="text-ink-muted group-hover:text-ink" aria-hidden />
          <Logo />
        </Link>
      ) : (
        <Logo />
      )}
      <LangMenu lang={lang} onChange={setLang} label={t('lang')} className="-mr-2.5" />
    </header>
  );
}
