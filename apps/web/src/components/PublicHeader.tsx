import { Link } from 'react-router';
import { LangMenu } from '@/components/LangMenu';
import { Logo } from '@/components/Logo';
import { type Lang, useLang } from '@/lib/i18n';

/** Top of the log-in, sign-up and email pages: the logo, which leads home, and the language. */
export function PublicHeader({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  const { t } = useLang({ lang: 'Language', home: 'Tabdoor home' }, { zh: { lang: '语言', home: 'Tabdoor 首页' }, ru: { lang: 'Язык', home: 'Tabdoor: главная' } });
  return (
    <header className="flex min-h-11 items-center justify-between gap-4">
      <Link to="/" aria-label={t('home')} className="inline-flex min-h-11 items-center">
        <Logo />
      </Link>
      <LangMenu lang={lang} onChange={setLang} label={t('lang')} className="-mr-2.5" />
    </header>
  );
}
