import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';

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

const COPY: Record<'login' | 'signup', { title: string; headline: ReactNode; lede: string; submit: string; busy: string; switchText: string; switchLink: string; path: string }> = {
  login: {
    title: 'Log in',
    headline: (
      <>
        Welcome back
      </>
    ),
    lede: 'Your desktops are where you left them.',
    submit: 'Log in',
    busy: 'Logging in…',
    switchText: 'New here?',
    switchLink: 'Create a free account',
    path: '/api/login',
  },
  signup: {
    title: 'Sign up',
    headline: (
      <>
        Create your account
      </>
    ),
    lede: 'Free during the beta. Add your first desktop in a minute.',
    submit: 'Create account',
    busy: 'Creating your account…',
    switchText: 'Have an account?',
    switchLink: 'Log in',
    path: '/api/signup',
  },
};

const field = 'h-12 text-base';

/**
 * The login and sign-up pages: one centred form. On a phone the main button
 * sits at the bottom of the screen, where a thumb reaches it.
 */
export default function Auth({ mode }: { mode: 'login' | 'signup' }) {
  const c = COPY[mode];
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
    document.title = `${c.title} · rdesk`;
    setError('');
    setHelp(false);
  }, [c.title]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'signup' && password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters for the password.`);
      return;
    }
    if (mode === 'signup' && notEmail === false) {
      setError('Don’t use your email address as the password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api('POST', c.path, { email, password });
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
        <Link to="/" className="w-fit" aria-label="rdesk home">
          <Logo />
        </Link>
        <span className="flex-1" />
        <Link to="/welcome" className="text-sm font-semibold text-ink-muted hover:text-ink">
          ← Back to site
        </Link>
      </header>

      <form onSubmit={submit} noValidate className="mx-auto flex w-full max-w-[400px] flex-1 flex-col sm:justify-center sm:py-12">
        <div className="grid flex-1 content-center gap-6 py-8 sm:flex-none sm:py-0">
          <nav aria-label="Account" className="order-2 grid grid-cols-2 gap-0.5 rounded-[11px] bg-[#ececE7] p-[3px] dark:bg-muted">
            <Link to={`/login${keep}`} className={seg(mode === 'login')} aria-current={mode === 'login' ? 'page' : undefined}>
              Log in
            </Link>
            <Link to={`/signup${keep}`} className={seg(mode === 'signup')} aria-current={mode === 'signup' ? 'page' : undefined}>
              Sign up
            </Link>
          </nav>

          {invite && (
            <p role="note" className="order-3 rounded-xl bg-tally px-3.5 py-3 text-sm leading-5 text-on-tally">
              <b>
                {invite.invitedBy ? `${invite.invitedBy} invited you` : 'You are invited'} to {invite.workspace}
              </b>{' '}
              as {invite.role}. {mode === 'signup' ? 'Sign up' : 'Log in'} with <b>{invite.email}</b> to join.
            </p>
          )}

          <div className="order-1 grid gap-1.5">
            <h1 className="display text-[32px] sm:text-[36px]">{c.headline}</h1>
            <p className="text-[15px] text-ink-muted">{c.lede}</p>
          </div>

          <div className="order-4 grid gap-4 sm:gap-[18px]">
            <div className="grid gap-2">
              <Label htmlFor="email" className="text-[13px] font-semibold">
                Email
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
                  Password
                </Label>
                {mode === 'login' && (
                  <button type="button" className="text-[13px] text-ink-muted underline-offset-4 hover:text-ink hover:underline" aria-expanded={help} onClick={() => setHelp((h) => !h)}>
                    Can’t log in?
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
                  aria-label={show ? 'Hide password' : 'Show password'}
                  aria-pressed={show}
                  onClick={() => setShow((s) => !s)}
                >
                  {show ? 'Hide' : 'Show'}
                </button>
              </div>
              {mode === 'signup' && (
                <p id="password-rule" className="grid gap-1.5 pt-1">
                  {rule(longEnough || null, `At least ${MIN_PASSWORD} characters`)}
                  {rule(notEmail, 'Not your email address')}
                </p>
              )}
              {help && (
                <p id="login-help" className="rounded-lg bg-tally/20 px-3 py-2.5 text-sm text-ink">
                  Passwords can’t be reset by email yet. Ask the person who runs this rdesk service to reset yours.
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
            {busy ? c.busy : c.submit}
          </Button>
          <p className="text-center text-sm text-ink-muted sm:text-left">
            {c.switchText}{' '}
            <Link to={other} className="font-semibold text-ink underline decoration-tally decoration-2 underline-offset-4">
              {c.switchLink}
            </Link>
            <span className="hidden sm:inline">{mode === 'login' && ' · free during the beta.'}</span>
          </p>
        </div>
      </form>

      <footer className="hidden flex-wrap gap-4 text-xs text-ink-muted sm:flex">
        <Link to="/help" className="hover:text-ink">
          Help center
        </Link>
        <span>Open source · AGPLv3</span>
      </footer>
    </div>
      <Showcase />
    </div>
  );
}

/** The dark panel beside the form on wide screens: the product in one picture. */
function Showcase() {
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
            <span className="rounded-full bg-tally/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-tally">direct · 18 ms</span>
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
            Remote that feels <span className="text-tally">local.</span>
          </p>
          <p className="text-[15px] leading-relaxed text-[#a7a7ad]">
            The pointer is drawn on your side, so it never waits for the network. The agent only dials out, and the key in your link never reaches the server.
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          {['Direct WebRTC', 'Up to 60 fps', 'End-to-end encrypted', 'No open ports'].map((t) => (
            <span key={t} className="inline-flex items-center gap-2 rounded-full border border-[#2a2a2e] bg-[#1b1b1e] px-3 py-1.5 text-[13px] font-semibold">
              <span className="size-1.5 rounded-full bg-tally" />
              {t}
            </span>
          ))}
        </div>
      </div>
    </aside>
  );
}
