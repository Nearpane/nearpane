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
        Welcome <span className="mark">back.</span>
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
        Get on <span className="mark">track.</span>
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

const field = 'h-12 border-2 border-ink/80 text-base';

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
        <Link to="/welcome" className="kicker text-ink-muted hover:text-ink">
          ← Back to site
        </Link>
      </header>

      <form onSubmit={submit} noValidate className="mx-auto flex w-full max-w-[420px] flex-1 flex-col sm:justify-center sm:py-12">
        <div className="grid flex-1 content-center gap-6 py-8 sm:flex-none sm:gap-7 sm:py-0">
          <nav aria-label="Account" className="grid grid-cols-2 border-2 border-ink">
            <Link to={`/login${keep}`} className={seg(mode === 'login')} aria-current={mode === 'login' ? 'page' : undefined}>
              Log in
            </Link>
            <Link to={`/signup${keep}`} className={seg(mode === 'signup')} aria-current={mode === 'signup' ? 'page' : undefined}>
              Sign up
            </Link>
          </nav>

          {invite && (
            <p role="note" className="bg-tally px-3 py-2.5 text-sm leading-5 text-on-tally">
              <b>
                {invite.invitedBy ? `${invite.invitedBy} invited you` : 'You are invited'} to {invite.workspace}
              </b>{' '}
              as {invite.role}. {mode === 'signup' ? 'Sign up' : 'Log in'} with <b>{invite.email}</b> to join.
            </p>
          )}

          <div className="grid gap-2.5">
            <h1 className="display text-[52px] sm:text-7xl">{c.headline}</h1>
            <p className="text-ink-muted">{c.lede}</p>
          </div>

          <div className="grid gap-4 sm:gap-[18px]">
            <div className="grid gap-2">
              <Label htmlFor="email" className="kicker text-ink-muted">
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
                <Label htmlFor="password" className="kicker text-ink-muted">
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
                  className="absolute top-1.5 right-1.5 h-9 px-2.5 font-mono text-[11px] font-semibold tracking-widest text-ink-muted uppercase hover:text-ink"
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
                <p id="login-help" className="border-l-4 border-tally pl-3 text-sm text-ink-muted">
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
          <Button type="submit" variant="live" className="h-14 w-full text-[17px] sm:h-[52px]" disabled={busy}>
            {busy ? c.busy : `${c.submit} →`}
          </Button>
          <p className="text-center text-sm text-ink-muted sm:text-left">
            {c.switchText}{' '}
            <Link to={other} className="font-extrabold text-ink underline decoration-tally decoration-4 underline-offset-4">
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
  );
}
