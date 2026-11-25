import { type FormEvent, useEffect, useState } from 'react';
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
    title: 'Sign up',
    lede: 'Free during the beta. Add your first desktop in a minute.',
    submit: 'Create account',
    busy: 'Creating your account…',
    switchText: 'Have an account?',
    switchLink: 'Log in',
    path: '/api/signup',
  },
};

const LAPS: [string, string, string][] = [
  ['Pointer', '0', 'ms'],
  ['Frame rate', '60', 'fps'],
  ['Open ports', '0', ''],
];

/** The login and sign-up pages: the form on one side, the race board on the other. */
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
          <div className="grid gap-3">
            <span className="kicker text-ink-muted">{mode === 'login' ? 'Welcome back' : 'Free during beta'}</span>
            <h1 className="display text-6xl">{c.title}</h1>
            <p className="text-ink-muted">{c.lede}</p>
          </div>
          <form onSubmit={submit} className="grid gap-5" noValidate>
            <div className="grid gap-2">
              <Label htmlFor="email" className="kicker text-ink-muted">
                Email
              </Label>
              <Input id="email" type="email" autoComplete="email" required autoFocus className="h-11 border-2 border-ink/80" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password" className="kicker text-ink-muted">
                Password
              </Label>
              <Input
                id="password"
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                required
                minLength={mode === 'signup' ? 10 : undefined}
                className="h-11 border-2 border-ink/80"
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
              <p role="alert" className="text-sm font-semibold text-danger">
                {error}
              </p>
            )}
            <Button type="submit" variant="live" className="h-12 text-base" disabled={busy}>
              {busy ? c.busy : c.submit}
            </Button>
          </form>
          <p className="text-sm text-ink-muted">
            {c.switchText}{' '}
            <Link to={other} className="font-bold text-ink underline decoration-tally decoration-4 underline-offset-4">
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

      <aside className="relative hidden flex-col justify-between overflow-hidden bg-[#111113] text-[#f4f4f4] lg:flex" aria-hidden>
        <div className="grid gap-6 p-12 pt-24">
          <span className="kicker text-tally">Open source · Free during beta</span>
          <p className="display text-[clamp(3.5rem,6vw,6.5rem)]">
            Remote that feels <span className="mark">local.</span>
          </p>
          <div className="mt-6 border-t-[3px] border-[#f4f4f4]">
            {LAPS.map(([label, v, unit], i) => (
              <div key={label} className="flex items-baseline justify-between border-b border-[#2a2a2e] py-4">
                <span className="flex items-baseline gap-4">
                  <span className="font-mono text-sm text-[#a0a0a6]">S{i + 1}</span>
                  <span className="text-lg font-extrabold">{label}</span>
                </span>
                <span className={`display text-4xl ${i === 0 ? 'bg-tally px-2.5 text-on-tally' : ''}`}>
                  {v}
                  {unit && <small className="ml-1 font-mono text-sm font-semibold not-italic">{unit}</small>}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="overflow-hidden border-y-[3px] border-on-tally bg-tally text-on-tally">
          <div className="flex w-max animate-[auth-run_28s_linear_infinite] motion-reduce:animate-none">
            {Array.from({ length: 4 }, () => ['0 ms pointer', '60 fps', 'Direct P2P', 'UDP', 'End-to-end encrypted', 'No open ports']).flat().map((w, i) => (
              <span key={i} className="display py-3 text-2xl whitespace-nowrap after:px-5 after:opacity-50 after:content-['///']">
                {w}
              </span>
            ))}
          </div>
        </div>
        <style>{'@keyframes auth-run { to { transform: translateX(-50%); } }'}</style>
      </aside>
    </div>
  );
}
