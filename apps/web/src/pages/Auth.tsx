import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LangSwitch } from '@/components/LangSwitch';
import { api } from '@/lib/api';
import { HOSTED } from '@/lib/hosted';
import { helpPage } from '@/lib/pages';
import { fmt, useLang } from '@/lib/i18n';

/** Where to go after logging in: back to a connect page or invite that sent us here, else the dashboard. */
function safeNext(next: string | null) {
  return next && /^\/(c\/[A-Za-z0-9_-]{8,64}|desktops\/[A-Za-z0-9_-]{8,64}|invite\/rdi_[A-Za-z0-9_-]{20,64}|account(\?plan=(pro|team))?|activity\/[A-Za-z0-9_-]{8,64}|teams\/[A-Za-z0-9_-]{8,64})$/.test(next) ? next : '/';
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
  'login.switchLinkSelf': 'Create an account',
  'signup.title': 'Sign up',
  'signup.h1': 'Get on',
  'signup.h2': 'track.',
  'signup.lede': 'Start on the Free plan. Add your first desktop in a minute.',
  'signup.ledeSelf': 'Add your first desktop in a minute.',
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
  helpNoMail: 'This server can’t send email, so passwords can’t be reset by email. Ask the person who runs this Tabdoor service to reset yours.',
  helpMail: 'Forgot your password? {link}.',
  helpMailLink: 'Get a reset link by email',
  beta: ' · free plan, no card needed.',
  helpCenter: 'Help center',
  oss: 'Open source · AGPLv3',
  inviteBy: '{who} invited you to {ws}',
  inviteYou: 'You are invited to {ws}',
  inviteLogin: 'as {role}. Log in with {email} to join.',
  inviteSignup: 'as {role}. Sign up with {email} to join.',
  'show.t1': 'Remote that feels',
  'show.t2': 'local.',
  'show.lede': 'The pointer is drawn on your side, so it never waits for the network. The agent only dials out, and the key in your link never reaches the server.',
  'show.chips': 'Direct WebRTC|Up to 60 fps|End-to-end encrypted|No open ports',
  'show.route': 'direct · 18 ms',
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
  'login.switchLinkSelf': '创建账号',
  'signup.title': '注册',
  'signup.h1': '准备',
  'signup.h2': '出发。',
  'signup.lede': '从免费版开始，一分钟加好第一台桌面。',
  'signup.ledeSelf': '一分钟加好第一台桌面。',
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
  helpNoMail: '这台服务器不能发邮件，所以无法通过邮件重置密码。请联系运营这个 Tabdoor 服务的人帮你重置。',
  helpMail: '忘记密码？{link}。',
  helpMailLink: '通过邮件获取重置链接',
  beta: ' · 有免费版，无需绑卡。',
  helpCenter: '帮助中心',
  oss: '开源 · AGPLv3',
  inviteBy: '{who} 邀请你加入 {ws}',
  inviteYou: '你被邀请加入 {ws}',
  inviteLogin: '角色为 {role}。请用 {email} 登录后加入。',
  inviteSignup: '角色为 {role}。请用 {email} 注册后加入。',
  'show.t1': '远程，快得像',
  'show.t2': '本地。',
  'show.lede': '指针在你这边绘制，不等网络。agent 只往外连，链接里的密钥不会到达服务器。',
  'show.chips': 'WebRTC 直连|最高 60 帧|端到端加密|零开放端口',
  'show.route': '直连 · 18 ms',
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
  'login.switchLinkSelf': 'Создать аккаунт',
  'signup.title': 'Регистрация',
  'signup.h1': 'На старт,',
  'signup.h2': 'внимание.',
  'signup.lede': 'Начните с плана Free. Первый рабочий стол — за минуту.',
  'signup.ledeSelf': 'Первый рабочий стол — за минуту.',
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
  helpNoMail: 'Этот сервер не умеет отправлять письма, поэтому сбросить пароль по почте нельзя. Попросите того, кто управляет этим сервисом Tabdoor, сбросить его.',
  helpMail: 'Забыли пароль? {link}.',
  helpMailLink: 'Получите ссылку для сброса по почте',
  beta: ' · есть бесплатный план, карта не нужна.',
  helpCenter: 'Справка',
  oss: 'Открытый код · AGPLv3',
  inviteBy: '{who} приглашает вас в {ws}',
  inviteYou: 'Вас приглашают в {ws}',
  inviteLogin: 'с ролью {role}. Войдите как {email}, чтобы присоединиться.',
  inviteSignup: 'с ролью {role}. Зарегистрируйтесь как {email}, чтобы присоединиться.',
  'show.t1': 'Удалённо, но как',
  'show.t2': 'локально.',
  'show.lede': 'Указатель рисуется на вашей стороне и не ждёт сети. Агент только подключается наружу, а ключ из ссылки не попадает на сервер.',
  'show.chips': 'Прямой WebRTC|До 60 к/с|Сквозное шифрование|Без открытых портов',
  'show.route': 'напрямую · 18 мс',
};

const field = 'h-12 text-base';

/**
 * The login and sign-up pages: one centred form. On a phone the main button
 * sits at the bottom of the screen, where a thumb reaches it.
 */
export default function Auth({ mode }: { mode: 'login' | 'signup' }) {
  const { lang, setLang, t } = useLang(AUTH_EN, { zh: AUTH_ZH, ru: AUTH_RU });
  // An open-source build (no plans, no prices) says nothing about free accounts.
  const m = (k: 'title' | 'h1' | 'h2' | 'lede' | 'submit' | 'busy' | 'switchText' | 'switchLink') =>
    !HOSTED && mode === 'signup' && k === 'lede' ? t('signup.ledeSelf') : !HOSTED && mode === 'login' && k === 'switchLink' ? t('login.switchLinkSelf') : t(`${mode}.${k}`);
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
    document.title = `${m('title')} · Tabdoor`;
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
      await api('POST', mode === 'login' ? '/api/login' : '/api/signup', { email, password, lang });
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
    `grid h-9 place-items-center rounded-lg text-sm font-semibold ${on ? 'bg-surface text-ink shadow-[0_1px_2px_rgba(11,11,12,0.1)]' : 'text-ink-muted hover:text-ink'}`;
  const longEnough = password.length >= MIN_PASSWORD;
  // null until there is something to compare.
  const notEmail = password && email ? password.trim().toLowerCase() !== email.trim().toLowerCase() : null;
  const rule = (ok: boolean | null, text: string) => (
    <span className={`flex items-center gap-2 text-[13px] ${ok ? 'text-ink' : 'text-ink-muted'}`}>
      <span
        className={`grid size-4 shrink-0 place-items-center rounded-full text-[10px] leading-none font-extrabold ${
          ok ? 'bg-online text-white' : ok === false && password ? 'bg-danger text-on-danger' : 'border-[1.5px] border-line-strong'
        }`}
        aria-hidden
      >
        {ok ? '✓' : ok === false && password ? '×' : ''}
      </span>
      {text}
    </span>
  );

  return (
    <div className="flex min-h-svh gap-3.5 bg-background lg:p-3.5">
    <div className="flex min-w-0 flex-1 flex-col px-5 pt-4 pb-5 sm:px-10 sm:py-6">
      <header className="flex items-center gap-4">
        <Link to="/" className="w-fit" aria-label="Tabdoor home">
          <Logo />
        </Link>
        <span className="flex-1" />
        <LangSwitch lang={lang} onChange={setLang} />
        {HOSTED && (
          <Link to="/welcome" className="hidden text-sm font-semibold text-ink-muted hover:text-ink sm:inline">
            {t('back')}
          </Link>
        )}
      </header>

      <form onSubmit={submit} noValidate className="mx-auto flex w-full max-w-[400px] flex-1 flex-col sm:justify-center sm:py-12">
        <div className="grid flex-1 content-center gap-6 py-8 sm:flex-none sm:py-0">
          <div className="grid gap-1.5">
            <h1 className="display text-[32px] sm:text-[36px]">
              {m('h1')} {m('h2')}
            </h1>
            <p className="text-[15px] text-ink-muted">{m('lede')}</p>
          </div>

          <nav aria-label="Account" className="grid grid-cols-2 gap-0.5 rounded-[11px] bg-[#ececE7] p-[3px] dark:bg-muted">
            <Link to={`/login${keep}`} className={seg(mode === 'login')} aria-current={mode === 'login' ? 'page' : undefined}>
              {t('login.title')}
            </Link>
            <Link to={`/signup${keep}`} className={seg(mode === 'signup')} aria-current={mode === 'signup' ? 'page' : undefined}>
              {t('signup.title')}
            </Link>
          </nav>

          {invite && (
            <p role="note" className="rounded-xl bg-tally px-3.5 py-3 text-sm leading-5 text-on-tally">
              <b>{fmt(t(invite.invitedBy ? 'inviteBy' : 'inviteYou'), { who: invite.invitedBy, ws: invite.workspace })}</b>{' '}
              {fmt(t(mode === 'signup' ? 'inviteSignup' : 'inviteLogin'), { role: invite.role, email: <b>{invite.email}</b> })}
            </p>
          )}

          <div className="grid gap-4 sm:gap-[18px]">
            <div className="grid gap-2">
              <Label htmlFor="email" className="text-[13px] font-semibold">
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
                <Label htmlFor="password" className="text-[13px] font-semibold">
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
                  className="absolute top-2 right-2 h-8 rounded-md bg-surface-sunken px-2.5 text-xs font-semibold text-ink-muted hover:text-ink"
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
                <p id="login-help" className="rounded-lg bg-tally/20 px-3 py-2.5 text-sm text-ink">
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
          <Button type="submit" variant="live" className="h-12 w-full text-[15px]" disabled={busy}>
            {busy ? m('busy') : m('submit')}
          </Button>
          <p className="text-center text-sm text-ink-muted sm:text-left">
            {m('switchText')}{' '}
            <Link to={other} className="font-semibold text-ink underline decoration-tally decoration-2 underline-offset-4">
              {m('switchLink')}
            </Link>
            <span className="hidden sm:inline">{HOSTED && mode === 'login' && t('beta')}</span>
          </p>
        </div>
      </form>

      <footer className="hidden flex-wrap gap-4 text-xs text-ink-muted sm:flex">
        <a href={helpPage(lang)} className="hover:text-ink">
          {t('helpCenter')}
        </a>
        <span>{t('oss')}</span>
      </footer>
    </div>
      <Showcase t={t} />
    </div>
  );
}

/** The dark panel beside the form on wide screens: the product in one picture. */
function Showcase({ t }: { t: (k: AuthKey) => string }) {
  return (
    <aside className="relative hidden flex-[1.1] flex-col justify-center overflow-hidden rounded-3xl bg-[#111113] p-14 text-[#f4f4f4] lg:flex" aria-hidden>
      <span className="pointer-events-none absolute -top-32 -right-32 size-[420px] rounded-full bg-[radial-gradient(circle,rgba(255,212,0,0.28),rgba(255,212,0,0)_70%)]" />
      <div className="relative grid max-w-[560px] gap-7">
        <div className="rounded-2xl border border-[#2a2a2e] bg-[#1b1b1e] p-2 shadow-[0_30px_60px_-20px_rgba(0,0,0,0.6)]">
          <div className="flex items-center gap-2 px-1.5 pt-1 pb-2.5">
            <span className="flex gap-1.5">
              <span className="size-2.5 rounded-full bg-[#3a3a3f]" />
              <span className="size-2.5 rounded-full bg-[#3a3a3f]" />
              <span className="size-2.5 rounded-full bg-[#3a3a3f]" />
            </span>
            <span className="flex-1" />
            <span className="rounded-full bg-tally/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-tally">{t('show.route')}</span>
          </div>
          <div className="relative aspect-video overflow-hidden rounded-[10px] bg-[linear-gradient(135deg,#1d2b3a,#2c4257)]">
            <span className="absolute top-[12%] left-[34%] h-[60%] w-[56%] rounded-md bg-[#e8ecf1] shadow-[0_10px_24px_rgba(0,0,0,0.3)]">
              <span className="block h-3 rounded-t-md bg-[#c6ced8]" />
            </span>
            <span className="absolute top-[50%] left-[8%] h-[34%] w-[34%] rounded-md bg-[#0f1720] shadow-[0_10px_24px_rgba(0,0,0,0.3)]" />
            <svg width="18" height="24" viewBox="0 0 18 24" className="absolute top-[46%] left-[58%]">
              <path d="M1 1v19l5-5 4 8 3-1.5-4-8h7z" fill="#ffd400" stroke="#0b0b0c" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
            <span className="absolute inset-x-0 bottom-0 h-3 bg-black/35" />
          </div>
        </div>
        <div className="grid gap-2.5">
          <p className="display text-[32px]">
            {t('show.t1')} <span className="text-tally">{t('show.t2')}</span>
          </p>
          <p className="text-[15px] leading-relaxed text-[#a7a7ad]">{t('show.lede')}</p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          {t('show.chips')
            .split('|')
            .map((c) => (
              <span key={c} className="inline-flex items-center gap-2 rounded-full border border-[#2a2a2e] bg-[#1b1b1e] px-3 py-1.5 text-[13px] font-semibold">
                <span className="size-1.5 rounded-full bg-tally" />
                {c}
              </span>
            ))}
        </div>
      </div>
    </aside>
  );
}
