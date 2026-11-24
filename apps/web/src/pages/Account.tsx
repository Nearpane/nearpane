import { ArrowLeft, LogOut } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, api, type User } from '@/lib/api';
import { ago, browser } from '@/lib/format';

interface LoginSession {
  id: string;
  ip: string;
  userAgent: string;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

export default function Account() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [sessions, setSessions] = useState<LoginSession[]>([]);

  const load = useCallback(async () => {
    try {
      setUser((await api<{ user: User }>('GET', '/api/me')).user);
      setSessions((await api<{ sessions: LoginSession[] }>('GET', '/api/me/sessions')).sessions);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) navigate('/login?next=%2Faccount', { replace: true });
    }
  }, [navigate]);
  useEffect(() => {
    void load();
  }, [load]);

  // Each form: run, toast the outcome, reload.
  const act = (fn: () => Promise<string | void>) => async (e?: FormEvent) => {
    e?.preventDefault();
    try {
      const done = await fn();
      if (done) toast.success(done);
      await load();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const [email, setEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (!user) return <div className="min-h-svh bg-background" />;

  return (
    <div className="min-h-svh bg-background">
      <main className="mx-auto grid max-w-2xl gap-5 px-5 py-6">
        <div>
          <Button variant="ghost" size="sm" asChild className="-ml-2">
            <Link to="/">
              <ArrowLeft /> Desktops
            </Link>
          </Button>
          <h1 className="mt-3 text-2xl font-semibold">Account</h1>
          <p className="text-sm text-muted-foreground">{user.email}</p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Signed-in browsers</CardTitle>
            <CardDescription>Sign out any you don’t recognise, then change your password.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {sessions.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 text-sm">
                    <div className="font-medium">
                      {browser(s.userAgent)}
                      {s.current && (
                        <Badge variant="secondary" className="ml-2">
                          This browser
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {s.ip || 'unknown address'} · signed in {ago(s.createdAt)} · last active {ago(s.lastUsedAt)}
                    </div>
                  </div>
                  {!s.current && (
                    <Button size="sm" variant="outline" onClick={act(async () => (await api('DELETE', `/api/me/sessions/${s.id}`, {}), 'Signed out'))}>
                      <LogOut /> Sign out
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {sessions.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-2"
                onClick={act(async () => {
                  const { signedOut } = await api<{ signedOut: number }>('POST', '/api/me/sessions/sign-out-others', {});
                  return `Signed out ${signedOut} other browser${signedOut === 1 ? '' : 's'}`;
                })}
              >
                Sign out all others
              </Button>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Password</CardTitle>
            <CardDescription>Changing it signs out your other browsers.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3"
              onSubmit={act(async () => {
                await api('POST', '/api/me/password', { current, password: next });
                setCurrent('');
                setNext('');
                return 'Password changed';
              })}
            >
              <Field id="pw-current" label="Current password">
                <Input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
              </Field>
              <Field id="pw-new" label="New password (at least 10 characters)">
                <Input id="pw-new" type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} />
              </Field>
              <Button type="submit" className="justify-self-start" disabled={!current || next.length < 10}>
                Change password
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Email</CardTitle>
            <CardDescription>You log in with it, and team invites are matched to it.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3"
              onSubmit={act(async () => {
                await api('POST', '/api/me/email', { email, password: emailPassword });
                setEmail('');
                setEmailPassword('');
                return 'Email changed';
              })}
            >
              <Field id="em-new" label="New email">
                <Input id="em-new" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field id="em-pw" label="Password">
                <Input id="em-pw" type="password" autoComplete="current-password" value={emailPassword} onChange={(e) => setEmailPassword(e.target.value)} />
              </Field>
              <Button type="submit" className="justify-self-start" disabled={!email || !emailPassword}>
                Change email
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="text-base">Delete account</CardTitle>
            <CardDescription>
              Removes your account and your personal workspace. Its desktops leave the account (their connect links keep working). Teams you own
              with other members must get another owner first.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!confirmDelete ? (
              <Button variant="outline" className="text-destructive" onClick={() => setConfirmDelete(true)}>
                Delete my account…
              </Button>
            ) : (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await api('POST', '/api/me/delete', { password: deletePassword });
                    navigate('/login', { replace: true });
                  } catch (err) {
                    toast.error((err as Error).message);
                  }
                }}
              >
                <Field id="del-pw" label="Password">
                  <Input id="del-pw" type="password" autoComplete="current-password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} />
                </Field>
                <Button type="submit" variant="destructive" disabled={!deletePassword}>
                  Delete forever
                </Button>
                <Button type="button" variant="ghost" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
