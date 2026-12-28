// Pages behind links in emails, and the form that sends one:
//   /forgot-password          ask for a reset link
//   /reset-password#t=<token> choose a new password
//   /verify-email#t=<token>   confirm the address
// Tokens live in the #fragment (never sent to the server with the page
// request); the page reads it, strips it from the address bar, and posts it.

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { LangSwitch } from '@/components/LangSwitch';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { type Lang, type Translate, useLang } from '@/lib/i18n';

const MIN_PASSWORD = 10;
const field = 'h-12 text-base';

const EN = {
  back: '← Back to log in',
  email: 'Email',
  newPassword: 'New password',
  ruleLen: 'At least {n} characters.',
  'forgot.title': 'Forgot password',
  'forgot.h1': 'Lost the',
  'forgot.h2': 'key?',
  'forgot.lede': 'Enter your account’s email. We’ll send a link to choose a new password.',
  'forgot.submit': 'Send reset link',
  'forgot.busy': 'Sending…',
  'forgot.sent': 'If an account uses {email}, a link is on its way. It works for an hour. Check your spam folder if it doesn’t arrive.',
  'reset.title': 'New password',
  'reset.h1': 'Pick a new',
  'reset.h2': 'password.',
  'reset.lede': 'Every browser signed in to your account will be signed out.',
  'reset.submit': 'Set password',
  'reset.busy': 'Saving…',
  'reset.done': 'Your password is changed. Log in with the new one.',
  'reset.login': 'Log in',
  'verify.title': 'Confirm email',
  'verify.h1': 'Checking',
  'verify.h2': 'the link…',
  'verify.ok1': 'Email',
  'verify.ok2': 'confirmed.',
  'verify.okLede': '{email} is confirmed. You can accept team invites sent to it.',
  'verify.continue': 'Go to your desktops',
  'verify.bad1': 'Link',
  'verify.bad2': 'not valid.',
  'verify.badLede': 'You can send a new link from your account page.',
  'verify.account': 'Account page',
  noLink: 'This page needs the link from the email. Open the link again, or ask for a new one.',
};
type Key = keyof typeof EN;

const ZH: Partial<Record<Key, string>> = {
  back: '← 返回登录',
  email: '邮箱',
  newPassword: '新密码',
  ruleLen: '至少 {n} 个字符。',
  'forgot.title': '忘记密码',
  'forgot.h1': '钥匙',
  'forgot.h2': '丢了？',
  'forgot.lede': '输入账号的邮箱，我们会发一个链接，让你设置新密码。',
  'forgot.submit': '发送重置链接',
  'forgot.busy': '正在发送…',
  'forgot.sent': '如果有账号使用 {email}，重置链接已经发出，一小时内有效。没收到的话请看看垃圾邮件。',
  'reset.title': '新密码',
  'reset.h1': '设置',
  'reset.h2': '新密码。',
  'reset.lede': '所有已登录你账号的浏览器都会被登出。',
  'reset.submit': '设置密码',
  'reset.busy': '正在保存…',
  'reset.done': '密码已修改，请用新密码登录。',
  'reset.login': '登录',
  'verify.title': '确认邮箱',
  'verify.h1': '正在检查',
  'verify.h2': '链接…',
  'verify.ok1': '邮箱',
  'verify.ok2': '已确认。',
  'verify.okLede': '{email} 已确认，现在可以接受发到这个邮箱的团队邀请。',
  'verify.continue': '前往我的桌面',
  'verify.bad1': '链接',
  'verify.bad2': '无效。',
  'verify.badLede': '可以在账号页面重新发送确认链接。',
  'verify.account': '账号页面',
  noLink: '这个页面需要邮件里的链接。请重新打开邮件中的链接，或者申请一个新的。',
};

const RU: Partial<Record<Key, string>> = {
  back: '← Ко входу',
  email: 'Email',
  newPassword: 'Новый пароль',
  ruleLen: 'Не короче {n} символов.',
  'forgot.title': 'Забыли пароль',
  'forgot.h1': 'Потеряли',
  'forgot.h2': 'ключ?',
  'forgot.lede': 'Введите email аккаунта. Мы пришлём ссылку, чтобы задать новый пароль.',
  'forgot.submit': 'Отправить ссылку',
  'forgot.busy': 'Отправляем…',
  'forgot.sent': 'Если аккаунт с адресом {email} существует, ссылка уже в пути. Она действует час. Если письма нет, проверьте спам.',
  'reset.title': 'Новый пароль',
  'reset.h1': 'Задайте новый',
  'reset.h2': 'пароль.',
  'reset.lede': 'Все браузеры, где выполнен вход в ваш аккаунт, будут разлогинены.',
  'reset.submit': 'Сохранить пароль',
  'reset.busy': 'Сохраняем…',
  'reset.done': 'Пароль изменён. Войдите с новым паролем.',
  'reset.login': 'Войти',
  'verify.title': 'Подтверждение email',
  'verify.h1': 'Проверяем',
  'verify.h2': 'ссылку…',
  'verify.ok1': 'Email',
  'verify.ok2': 'подтверждён.',
  'verify.okLede': 'Адрес {email} подтверждён. Теперь можно принимать приглашения в команды, отправленные на него.',
  'verify.continue': 'К рабочим столам',
  'verify.bad1': 'Ссылка',
  'verify.bad2': 'недействительна.',
  'verify.badLede': 'Новую ссылку можно отправить со страницы аккаунта.',
  'verify.account': 'Страница аккаунта',
  noLink: 'Этой странице нужна ссылка из письма. Откройте её снова или запросите новую.',
};

/** The token from #t=…, removed from the address bar once read. */
function useFragmentToken() {
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get('t') ?? '');
  useEffect(() => {
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }, []);
  return token;
}

function Shell({ lang, setLang, t, title, h1, h2, lede, children }: { lang: Lang; setLang: (l: Lang) => void; t: Translate<Key>; title: string; h1: string; h2: string; lede?: ReactNode; children?: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · Tabdoor`;
  }, [title]);
  return (
    <div className="flex min-h-svh flex-col bg-background px-5 pt-4 pb-5 sm:px-10 sm:py-6">
      <header className="flex items-center gap-4">
        <Link to="/" className="w-fit" aria-label="Tabdoor home">
          <Logo />
        </Link>
        <span className="flex-1" />
        <LangSwitch lang={lang} onChange={setLang} />
        <Link to="/login" className="hidden text-sm font-semibold text-ink-muted hover:text-ink sm:inline">
          {t('back')}
        </Link>
      </header>
      <main className="mx-auto grid w-full max-w-[420px] flex-1 content-center gap-6 py-8 sm:gap-7">
        <div className="grid gap-1.5">
          <h1 className="display text-[32px] [word-break:keep-all] sm:text-[36px]">
            {h1} {h2}
          </h1>
          {lede && <p className="text-[15px] text-ink-muted">{lede}</p>}
        </div>
        {children}
      </main>
    </div>
  );
}

const Alert = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="text-sm font-semibold text-danger">
    {children}
  </p>
);

const Note = ({ children }: { children: ReactNode }) => (
  <p role="status" className="rounded-lg bg-tally/20 px-3 py-2.5 text-sm">
    {children}
  </p>
);

export function ForgotPassword() {
  const { lang, setLang, t } = useLang(EN, { zh: ZH, ru: RU });
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('POST', '/api/password-reset', { email, lang });
      setSent(email.trim());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell lang={lang} setLang={setLang} t={t} title={t('forgot.title')} h1={t('forgot.h1')} h2={t('forgot.h2')} lede={t('forgot.lede')}>
      {sent ? (
        <Note>{t('forgot.sent').replace('{email}', sent)}</Note>
      ) : (
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="email" className="text-[13px] font-semibold">
              {t('email')}
            </Label>
            <Input id="email" type="email" autoComplete="email" required autoFocus className={field} value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" variant="live" className="h-14 w-full text-[17px] sm:h-[52px]" disabled={busy || !email.trim()}>
            {busy ? t('forgot.busy') : `${t('forgot.submit')} →`}
          </Button>
        </form>
      )}
    </Shell>
  );
}

export function ResetPassword() {
  const { lang, setLang, t } = useLang(EN, { zh: ZH, ru: RU });
  const token = useFragmentToken();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('POST', '/api/password-reset/confirm', { token, password });
      setDone(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell lang={lang} setLang={setLang} t={t} title={t('reset.title')} h1={t('reset.h1')} h2={t('reset.h2')} lede={!done && token ? t('reset.lede') : undefined}>
      {!token ? (
        <Alert>{t('noLink')}</Alert>
      ) : done ? (
        <>
          <Note>{t('reset.done')}</Note>
          <Button asChild variant="live" className="h-14 w-full text-[17px] sm:h-[52px]">
            <Link to="/login">{t('reset.login')} →</Link>
          </Button>
        </>
      ) : (
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="password" className="text-[13px] font-semibold">
              {t('newPassword')}
            </Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              autoFocus
              minLength={MIN_PASSWORD}
              className={field}
              aria-describedby="password-rule"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <p id="password-rule" className="text-[13px] text-ink-muted">
              {t('ruleLen').replace('{n}', String(MIN_PASSWORD))}
            </p>
          </div>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" variant="live" className="h-14 w-full text-[17px] sm:h-[52px]" disabled={busy || password.length < MIN_PASSWORD}>
            {busy ? t('reset.busy') : `${t('reset.submit')} →`}
          </Button>
        </form>
      )}
    </Shell>
  );
}

export function VerifyEmail() {
  const { lang, setLang, t } = useLang(EN, { zh: ZH, ru: RU });
  const token = useFragmentToken();
  const [state, setState] = useState<{ email: string } | { error: string } | null>(token ? null : { error: '' });
  // The link works once: post it once, even when effects run twice (StrictMode).
  const request = useRef<Promise<{ email: string }> | null>(null);

  useEffect(() => {
    if (!token) return;
    let gone = false;
    request.current ??= api<{ email: string }>('POST', '/api/verify-email', { token });
    request.current.then(
      (r) => !gone && setState(r),
      (e: Error) => !gone && setState({ error: e.message }),
    );
    return () => {
      gone = true;
    };
  }, [token]);

  if (!state) return <Shell lang={lang} setLang={setLang} t={t} title={t('verify.title')} h1={t('verify.h1')} h2={t('verify.h2')} />;
  if ('email' in state) {
    return (
      <Shell lang={lang} setLang={setLang} t={t} title={t('verify.title')} h1={t('verify.ok1')} h2={t('verify.ok2')} lede={t('verify.okLede').replace('{email}', state.email)}>
        <Button asChild variant="live" className="h-14 w-full text-[17px] sm:h-[52px]">
          <Link to="/">{t('verify.continue')} →</Link>
        </Button>
      </Shell>
    );
  }
  return (
    <Shell lang={lang} setLang={setLang} t={t} title={t('verify.title')} h1={t('verify.bad1')} h2={t('verify.bad2')} lede={t('verify.badLede')}>
      <Alert>{state.error || t('noLink')}</Alert>
      <Button asChild variant="outline" className="h-12 w-full">
        <Link to="/account">{t('verify.account')}</Link>
      </Button>
    </Shell>
  );
}
