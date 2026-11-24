import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import { HeroScreen } from './Landing';

/** Where to go after logging in: back to a connect page or invite that sent us here, else the dashboard. */
function safeNext(next: string | null) {
  return next && /^\/(c\/[A-Za-z0-9_-]{8,64}|desktops\/[A-Za-z0-9_-]{8,64}|invite\/rdi_[A-Za-z0-9_-]{20,64}|account|activity\/[A-Za-z0-9_-]{8,64}|teams\/[A-Za-z0-9_-]{8,64})$/.test(next) ? next : '/';
}

const COPY = {
  login: {
    title: 'Log in',
    lede: 'Welcome back. Your desktops are where you left them.',
    submit: 'Log in',
    busy: 'Logging in…',
    switchText: 'No account yet?',
    switchLink: 'Create one',
    path: '/api/login',
  },
  signup: {
    title: 'Create your account',
    lede: 'Free during the beta. Add your first desktop in a minute.',
    submit: 'Create account',
    busy: 'Creating your account…',
    switchText: 'Have an account?',
    switchLink: 'Log in',
    path: '/api/signup',
  },
};

/** The login and sign-up pages: the form on one side, a live desktop on the other. */
export default function Auth({ mode }: { mode: 'login' | 'signup' }) {
  const c = COPY[mode];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next');
  const other = `${mode === 'login' ? '/signup' : '/login'}${next ? `?next=${encodeURIComponent(next)}` : ''}`;

  useEffect(() => {
    document.title = `${c.title} · rdesk`;
    setError('');
  }, [c.title]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'signup' && password.length < 10) {
      setError('Use at least 10 characters for the password.');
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

  return (
    <div className="grid min-h-svh bg-background lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <main className="flex flex-col px-5 py-6 sm:px-10">
        <Link to="/" className="w-fit" aria-label="rdesk home">
          <Logo />
        </Link>
        <div className="mx-auto grid w-full max-w-sm flex-1 content-center gap-8 py-12">
          <div className="grid gap-2">
            <h1 className="text-[34px] leading-10 font-extrabold tracking-tight">{c.title}</h1>
            <p className="text-ink-muted">{c.lede}</p>
          </div>
          <form onSubmit={submit} className="grid gap-5" noValidate>
            <div className="grid gap-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="email" required autoFocus className="h-10" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                required
                minLength={mode === 'signup' ? 10 : undefined}
                className="h-10"
                aria-invalid={!!error || undefined}
                aria-describedby={mode === 'signup' ? 'password-hint' : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              {mode === 'signup' && (
                <p id="password-hint" className="text-xs text-ink-muted">
                  At least 10 characters.
                </p>
              )}
            </div>
            {error && (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            )}
            <Button type="submit" size="lg" className="h-10" disabled={busy}>
              {busy ? c.busy : c.submit}
            </Button>
          </form>
          <p className="text-sm text-ink-muted">
            {c.switchText}{' '}
            <Link to={other} className="font-medium text-ink underline underline-offset-4">
              {c.switchLink}
            </Link>
          </p>
        </div>
        <p className="text-xs text-ink-muted">
          <Link to="/help" className="hover:text-ink">
            Help center
          </Link>
          {mode === 'login' && <> · Forgot your password? Ask the person who runs this rdesk service to reset it.</>}
        </p>
      </main>

      <aside className="landing relative hidden !min-h-0 overflow-hidden !bg-video lg:grid lg:place-items-center" aria-hidden>
        <div className="grid w-full max-w-[640px] gap-8 px-12">
          <HeroScreen />
          <div className="grid gap-2 text-[var(--v-ink)]">
            <span className="label" style={{ color: 'var(--v-muted)' }}>
              Pointer delay 0 ms · up to 60 fps · direct
            </span>
            <p className="font-heading text-3xl leading-tight font-bold tracking-tight">Remote that feels local.</p>
          </div>
        </div>
      </aside>
    </div>
  );
}
