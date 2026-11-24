import { type FormEvent, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';

/** Where to go after logging in: back to a connect page or invite that sent us here, else the dashboard. */
function safeNext(next: string | null) {
  return next && /^\/(c\/[A-Za-z0-9_-]{8,64}|desktops\/[A-Za-z0-9_-]{8,64}|invite\/rdi_[A-Za-z0-9_-]{20,64}|account)$/.test(next) ? next : '/';
}

export default function Login() {
  const [signup, setSignup] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const [params] = useSearchParams();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('POST', signup ? '/api/signup' : '/api/login', { email, password });
      const next = safeNext(params.get('next'));
      // A connect page is a full page load (it reads the session cookie on its websocket).
      if (next.startsWith('/c/')) location.assign(next);
      else navigate(next, { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-svh place-items-center bg-background p-4">
      <div className="grid w-full max-w-sm justify-items-center gap-4">
      <Card className="w-full">
        <CardHeader>
          <CardTitle>
            <Logo className="text-xl" />
          </CardTitle>
          <CardDescription>{signup ? 'Create an account to manage your desktops.' : 'Log in to see your desktops.'}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid gap-4" noValidate>
            <div className="grid gap-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                autoComplete={signup ? 'new-password' : 'current-password'}
                required
                minLength={10}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              {signup && <p className="text-xs text-muted-foreground">At least 10 characters.</p>}
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="submit" disabled={busy}>
              {signup ? 'Create account' : 'Log in'}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              {signup ? 'Have an account?' : 'No account yet?'}{' '}
              <button
                type="button"
                className="text-foreground underline underline-offset-4"
                onClick={() => {
                  setSignup(!signup);
                  setError('');
                }}
              >
                {signup ? 'Log in' : 'Create one'}
              </button>
            </p>
          </form>
        </CardContent>
      </Card>
      <a href="/help" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
        Help center
      </a>
      </div>
    </main>
  );
}
