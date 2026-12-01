import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LangSwitch } from '@/components/LangSwitch';
import { api } from '@/lib/api';
import { fmt, useLang } from '@/lib/i18n';

/** Where to go after logging in: back to a connect page or invite that sent us here, else the dashboard. */
function safeNext(next: string | null) {
  return next && /^\/(c\/[A-Za-z0-9_-]{8,64}|desktops\/[A-Za-z0-9_-]{8,64}|invite\/rdi_[A-Za-z0-9_-]{20,64}|account|activity\/[A-Za-z0-9_-]{8,64}|teams\/[A-Za-z0-9_-]{8,64})$/.test(next) ? next : '/';
}

const MIN_PASSWORD = 10;

interface InvitePreview {
  workspace: string;
  email: string;
  role: string;
  invitedBy: string | null;
}

export const AUTH_EN = {
  'login.title': 'Log in',
  'login.h1': 'Welcome',
  'login.h2': 'back.',
  'login.lede': 'Your desktops are where you left them.',
  'login.submit': 'Log in',
  'login.busy': 'Logging in…',
  'login.switchText': 'New here?',
  'login.switchLink': 'Create a free account',
  'signup.title': 'Sign up',
  'signup.h1': 'Get on',
  'signup.h2': 'track.',
  'signup.lede': 'Free during the beta. Add your first desktop in a minute.',
  'signup.submit': 'Create account',
  'signup.busy': 'Creating your account…',
  'signup.switchText': 'Have an account?',
  'signup.switchLink': 'Log in',
  back: '← Back to site',
  email: 'Email',
  password: 'Password',
  cantLogin: 'Can’t log in?',
  show: 'Show',
  hide: 'Hide',
  showPw: 'Show password',
  hidePw: 'Hide password',
  ruleLen: 'At least {n} characters',
  ruleNotEmail: 'Not your email address',
  errLen: 'Use at least {n} characters for the password.',
  errEmail: 'Don’t use your email address as the password.',
  helpNoMail: 'This server can’t send email, so passwords can’t be reset by email. Ask the person who runs this rdesk service to reset yours.',
  helpMail: 'Forgot your password? {link}.',
  helpMailLink: 'Get a reset link by email',
  beta: ' · free during the beta.',
  helpCenter: 'Help center',
  oss: 'Open source · AGPLv3',
  inviteBy: '{who} invited you to {ws}',
  inviteYou: 'You are invited to {ws}',
  inviteLogin: 'as {role}. Log in with {email} to join.',
  inviteSignup: 'as {role}. Sign up with {email} to join.',
};
type AuthKey = keyof typeof AUTH_EN;

export const AUTH_ZH: Partial<Record<AuthKey, string>> = {
  'login.title': '登录',
  'login.h1': '欢迎',
  'login.h2': '回来。',
  'login.lede': '你的桌面都还在原处。',
  'login.submit': '登录',
  'login.busy': '正在登录…',
  'login.switchText': '第一次来？',
  'login.switchLink': '免费创建账号',
  'signup.title': '注册',
  'signup.h1': '准备',
  'signup.h2': '出发。',
  'signup.lede': '测试期免费，一分钟加好第一台桌面。',
  'signup.submit': '创建账号',
  'signup.busy': '正在创建账号…',
  'signup.switchText': '已有账号？',
  'signup.switchLink': '登录',
  back: '← 返回首页',
  email: '邮箱',
  password: '密码',
  cantLogin: '登录不了？',
  show: '显示',
  hide: '隐藏',
  showPw: '显示密码',
  hidePw: '隐藏密码',
  ruleLen: '至少 {n} 个字符',
  ruleNotEmail: '不能和邮箱相同',
  errLen: '密码至少需要 {n} 个字符。',
  errEmail: '不要用邮箱地址当密码。',
  helpNoMail: '这台服务器不能发邮件，所以无法通过邮件重置密码。请联系运营这个 rdesk 服务的人帮你重置。',
  helpMail: '忘记密码？{link}。',
  helpMailLink: '通过邮件获取重置链接',
  beta: ' · 测试期免费。',
  helpCenter: '帮助中心',
  oss: '开源 · AGPLv3',
  inviteBy: '{who} 邀请你加入 {ws}',
  inviteYou: '你被邀请加入 {ws}',
  inviteLogin: '角色为 {role}。请用 {email} 登录后加入。',
  inviteSignup: '角色为 {role}。请用 {email} 注册后加入。',
};

export const AUTH_RU: Partial<Record<AuthKey, string>> = {
  'login.title': 'Вход',
  'login.h1': 'С возвращением',
  'login.h2': 'снова.',
  'login.lede': 'Ваши рабочие столы там же, где вы их оставили.',
  'login.submit': 'Войти',
  'login.busy': 'Входим…',
  'login.switchText': 'Впервые здесь?',
  'login.switchLink': 'Создать бесплатный аккаунт',
  'signup.title': 'Регистрация',
  'signup.h1': 'На старт,',
  'signup.h2': 'внимание.',
  'signup.lede': 'Бесплатно во время беты. Первый рабочий стол — за минуту.',
  'signup.submit': 'Создать аккаунт',
  'signup.busy': 'Создаём аккаунт…',
  'signup.switchText': 'Уже есть аккаунт?',
  'signup.switchLink': 'Войти',
  back: '← На сайт',
  email: 'Email',
  password: 'Пароль',
  cantLogin: 'Не получается войти?',
  show: 'Показать',
  hide: 'Скрыть',
  showPw: 'Показать пароль',
  hidePw: 'Скрыть пароль',
  ruleLen: 'Не короче {n} символов',
  ruleNotEmail: 'Не совпадает с email',
  errLen: 'Пароль должен быть не короче {n} символов.',
  errEmail: 'Не используйте email в качестве пароля.',
  helpNoMail: 'Этот сервер не умеет отправлять письма, поэтому сбросить пароль по почте нельзя. Попросите того, кто управляет этим сервисом rdesk, сбросить его.',
  helpMail: 'Забыли пароль? {link}.',
  helpMailLink: 'Получите ссылку для сброса по почте',
  beta: ' · бесплатно во время беты.',
  helpCenter: 'Справка',
  oss: 'Открытый код · AGPLv3',
  inviteBy: '{who} приглашает вас в {ws}',
  inviteYou: 'Вас приглашают в {ws}',
  inviteLogin: 'с ролью {role}. Войдите как {email}, чтобы присоединиться.',
  inviteSignup: 'с ролью {role}. Зарегистрируйтесь как {email}, чтобы присоединиться.',
};

const field = 'h-12 border-2 border-ink/80 text-base';

/**
 * The login and sign-up pages: one centred form. On a phone the main button
 * sits at the bottom of the screen, where a thumb reaches it.
 */
export default function Auth({ mode }: { mode: 'login' | 'signup' }) {
  const { lang, setLang, t } = useLang(AUTH_EN, { zh: AUTH_ZH, ru: AUTH_RU });
  const m = (k: 'title' | 'h1' | 'h2' | 'lede' | 'submit' | 'busy' | 'switchText' | 'switchLink') => t(`${mode}.${k}`);
  const [mail, setMail] = useState<boolean | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [help, setHelp] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next');
  const keep = next ? `?next=${encodeURIComponent(next)}` : '';
  const other = `${mode === 'login' ? '/signup' : '/login'}${keep}`;
  // Sent here from an invite link: say what it is for, and sign up with the invited address.
  const inviteToken = next?.match(/^\/invite\/(rdi_[A-Za-z0-9_-]{20,64})$/)?.[1] ?? null;
  const [invite, setInvite] = useState<InvitePreview | null>(null);

  useEffect(() => {
    if (!inviteToken) return;
    api<InvitePreview>('GET', `/api/invites/${inviteToken}/preview`).then(
      (p) => {
        setInvite(p);
        setEmail((e) => e || p.email);
      },
      () => setInvite(null),
    );
  }, [inviteToken]);
  const lockEmail = mode === 'signup' && !!invite;

  useEffect(() => {
    document.title = `${m('title')} · rdesk`;
    setError('');
    setHelp(false);
  }, [mode, lang]);

  // Whether "Can't log in?" can offer a reset link by email.
  useEffect(() => {
    if (!help || mail !== null) return;
    api<{ mail: boolean }>('GET', '/api/auth-options').then(
      (o) => setMail(o.mail),
      () => setMail(false),
    );
  }, [help, mail]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'signup' && password.length < MIN_PASSWORD) {
      setError(t('errLen').replace('{n}', String(MIN_PASSWORD)));
      return;
    }
    if (mode === 'signup' && notEmail === false) {
      setError(t('errEmail'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api('POST', mode === 'login' ? '/api/login' : '/api/signup', { email, password });
      const to = safeNext(next);
      // A connect page is a full page load (it reads the session cookie on its websocket).
      if (to.startsWith('/c/')) location.assign(to);
      else navigate(to, { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const seg = (on: boolean) =>
    `grid h-11 place-items-center font-black uppercase italic tracking-wide ${on ? 'bg-ink text-canvas' : 'text-ink-muted hover:text-ink'}`;
  const longEnough = password.length >= MIN_PASSWORD;
  // null until there is something to compare.
  const notEmail = password && email ? password.trim().toLowerCase() !== email.trim().toLowerCase() : null;
  const rule = (ok: boolean | null, text: string) => (
    <span className={`flex items-center gap-2 text-[13px] ${ok ? 'text-ink' : 'text-ink-muted'}`}>
      <span
        className={`grid size-4 shrink-0 place-items-center text-[11px] leading-none font-extrabold ${
          ok ? 'bg-online text-[#0b0b0c]' : ok === false && password ? 'bg-danger text-on-danger' : 'border-2 border-line-strong'
        }`}
        aria-hidden
      >
        {ok ? '✓' : ok === false && password ? '×' : ''}
      </span>
      {text}
    </span>
  );

  return (
    <div className="flex min-h-svh flex-col bg-background px-5 pt-4 pb-5 sm:px-10 sm:py-6">
      <header className="flex items-center gap-4">
        <Link to="/" className="w-fit" aria-label="rdesk home">
          <Logo />
        </Link>
        <span className="flex-1" />
        <LangSwitch lang={lang} onChange={setLang} />
        <Link to="/welcome" className="kicker hidden text-ink-muted hover:text-ink sm:inline">
          {t('back')}
        </Link>
      </header>

      <form onSubmit={submit} noValidate className="mx-auto flex w-full max-w-[420px] flex-1 flex-col sm:justify-center sm:py-12">
        <div className="grid flex-1 content-center gap-6 py-8 sm:flex-none sm:gap-7 sm:py-0">
          <nav aria-label="Account" className="grid grid-cols-2 border-2 border-ink">
            <Link to={`/login${keep}`} className={seg(mode === 'login')} aria-current={mode === 'login' ? 'page' : undefined}>
              {t('login.title')}
            </Link>
            <Link to={`/signup${keep}`} className={seg(mode === 'signup')} aria-current={mode === 'signup' ? 'page' : undefined}>
              {t('signup.title')}
            </Link>
          </nav>

          {invite && (
            <p role="note" className="bg-tally px-3 py-2.5 text-sm leading-5 text-on-tally">
              <b>{fmt(t(invite.invitedBy ? 'inviteBy' : 'inviteYou'), { who: invite.invitedBy, ws: invite.workspace })}</b>{' '}
              {fmt(t(mode === 'signup' ? 'inviteSignup' : 'inviteLogin'), { role: invite.role, email: <b>{invite.email}</b> })}
            </p>
          )}

          <div className="grid gap-2.5">
            <h1 className="display text-[52px] sm:text-7xl">
              {m('h1')} <span className="mark">{m('h2')}</span>
            </h1>
            <p className="text-ink-muted">{m('lede')}</p>
          </div>

          <div className="grid gap-4 sm:gap-[18px]">
            <div className="grid gap-2">
              <Label htmlFor="email" className="kicker text-ink-muted">
                {t('email')}
              </Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                required
                autoFocus={!lockEmail}
                readOnly={lockEmail}
                className={`${field} ${lockEmail ? 'border-line-strong text-ink-muted' : ''}`}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <div className="flex items-baseline justify-between gap-3">
                <Label htmlFor="password" className="kicker text-ink-muted">
                  {t('password')}
                </Label>
                {mode === 'login' && (
                  <button type="button" className="text-[13px] text-ink-muted underline-offset-4 hover:text-ink hover:underline" aria-expanded={help} onClick={() => setHelp((h) => !h)}>
                    {t('cantLogin')}
                  </button>
                )}
              </div>
              <div className="relative">
                <Input
                  id="password"
                  type={show ? 'text' : 'password'}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  required
                  minLength={mode === 'signup' ? MIN_PASSWORD : undefined}
                  className={`${field} pr-20`}
                  aria-invalid={!!error || undefined}
                  aria-describedby={mode === 'signup' ? 'password-rule' : help ? 'login-help' : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="absolute top-1.5 right-1.5 h-9 px-2.5 font-mono text-[11px] font-semibold tracking-widest text-ink-muted uppercase hover:text-ink"
                  aria-label={show ? t('hidePw') : t('showPw')}
                  aria-pressed={show}
                  onClick={() => setShow((s) => !s)}
                >
                  {show ? t('hide') : t('show')}
                </button>
              </div>
              {mode === 'signup' && (
                <p id="password-rule" className="grid gap-1.5 pt-1">
                  {rule(longEnough || null, t('ruleLen').replace('{n}', String(MIN_PASSWORD)))}
                  {rule(notEmail, t('ruleNotEmail'))}
                </p>
              )}
              {help && mail !== null && (
                <p id="login-help" className="border-l-4 border-tally pl-3 text-sm text-ink-muted">
                  {mail
                    ? fmt(t('helpMail'), {
                        link: (
                          <Link to={`/forgot-password${email ? `?email=${encodeURIComponent(email)}` : ''}`} className="font-semibold text-ink underline underline-offset-4">
                            {t('helpMailLink')}
                          </Link>
                        ),
                      })
                    : t('helpNoMail')}
                </p>
              )}
            </div>
            {error && (
              <p role="alert" className="text-sm font-semibold text-danger">
                {error}
              </p>
            )}
          </div>
        </div>

        <div className="grid gap-3.5 sm:mt-7">
          <Button type="submit" variant="live" className="h-14 w-full text-[17px] sm:h-[52px]" disabled={busy}>
            {busy ? m('busy') : `${m('submit')} →`}
          </Button>
          <p className="text-center text-sm text-ink-muted sm:text-left">
            {m('switchText')}{' '}
            <Link to={other} className="font-extrabold text-ink underline decoration-tally decoration-4 underline-offset-4">
              {m('switchLink')}
            </Link>
            <span className="hidden sm:inline">{mode === 'login' && t('beta')}</span>
          </p>
        </div>
      </form>

      <footer className="hidden flex-wrap gap-4 text-xs text-ink-muted sm:flex">
        <Link to="/help" className="hover:text-ink">
          {t('helpCenter')}
        </Link>
        <span>{t('oss')}</span>
      </footer>
    </div>
  );
}
