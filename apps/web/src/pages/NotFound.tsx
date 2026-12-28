import { useEffect } from 'react';
import { Link } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { fmt, useLang } from '@/lib/i18n';
import { helpPage } from '@/lib/pages';

const EN = {
  title: 'Not found',
  home: 'Tabdoor home',
  h1: 'Nothing on this channel',
  body: "The page at {path} doesn't exist. Check the address, or go back to your desktops.",
  desktops: 'Go to desktops',
  help: 'Help center',
};
type Key = keyof typeof EN;

const ZH: Partial<Record<Key, string>> = {
  title: '找不到页面',
  home: 'Tabdoor 首页',
  h1: '这个频道没有信号',
  body: '{path} 这个页面不存在。检查一下地址，或者回到你的桌面列表。',
  desktops: '前往我的桌面',
  help: '帮助中心',
};

const RU: Partial<Record<Key, string>> = {
  title: 'Не найдено',
  home: 'Tabdoor: главная',
  h1: 'На этом канале пусто',
  body: 'Страницы {path} не существует. Проверьте адрес или вернитесь к рабочим столам.',
  desktops: 'К рабочим столам',
  help: 'Справочный центр',
};

/** Any path the app doesn't know: the "no signal" screen. */
export default function NotFound() {
  const { lang, t } = useLang(EN, { zh: ZH, ru: RU });
  const title = t('title');
  useEffect(() => {
    document.title = `${title} · Tabdoor`;
  }, [title]);
  return (
    <main className="grid min-h-svh grid-rows-[auto_1fr] bg-background px-5 py-6 sm:px-10">
      <Link to="/" className="w-fit" aria-label={t('home')}>
        <Logo />
      </Link>
      <div className="grid place-items-center">
        <div className="grid w-full max-w-lg justify-items-center gap-5 px-4 py-12 text-center">
          <div className="w-full max-w-[400px] rounded-[22px] bg-[#111113] p-2.5 shadow-float" aria-hidden>
            <div className="flex aspect-[16/10] flex-col overflow-hidden rounded-[14px]">
              <div className="flex flex-1 opacity-90">
                {['#ffffff', '#ffd400', '#7fe0e6', '#5bd38a', '#e86bd8', '#e5372b', '#2b4fd8'].map((c) => (
                  <span key={c} className="flex-1" style={{ background: c }} />
                ))}
              </div>
              <div className="grid h-[22%] place-items-center bg-[#1b1b1e] font-mono text-[13px] tracking-[0.2em] text-tally">NO SIGNAL · 404</div>
            </div>
          </div>
          <h1 className="display text-[32px] sm:text-[36px]">{t('h1')}</h1>
          <p className="max-w-sm text-ink-muted">{fmt(t('body'), { path: <code className="font-mono text-sm break-all text-ink">{location.pathname}</code> })}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="live" asChild>
              <Link to="/">{t('desktops')}</Link>
            </Button>
            <Button variant="outline" asChild>
              <a href={helpPage(lang)}>{t('help')}</a>
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
