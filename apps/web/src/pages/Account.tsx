import { LogOut } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import AppShell from '@/components/AppShell';
import PlanCard from '@/components/PlanCard';
import RelayCard from '@/components/RelayCard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, api, type User, type Workspace } from '@/lib/api';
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
  const [personal, setPersonal] = useState<Workspace | null>(null);
  /** The server sends email (else addresses can't be confirmed, and that isn't asked for). */
  const [mail, setMail] = useState(false);
  const [sessions, setSessions] = useState<LoginSession[]>([]);

  const load = useCallback(async () => {
    try {
      const me = await api<{ user: User; workspaces: Workspace[] }>('GET', '/api/me');
      setUser(me.user);
      setPersonal(me.workspaces.find((w) => w.personal) ?? null);
      setMail((await api<{ mail: boolean }>('GET', '/api/auth-options')).mail);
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
    <AppShell>
      <main className="mx-auto grid max-w-2xl gap-5 px-4 py-6 sm:px-6 lg:py-8">
        <div>
          <h1 className="display text-[30px] sm:text-[34px]">Account</h1>
          <p className="text-sm text-muted-foreground">{user.email}</p>
        </div>

        {personal && <PlanCard workspaceId={personal.id} manage personal />}

        <RelayCard />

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
            <CardTitle className="flex items-center gap-2 text-base">
              Email
              {mail && (user.emailVerified ? <Badge variant="secondary">Confirmed</Badge> : <Badge variant="outline">Not confirmed</Badge>)}
            </CardTitle>
            <CardDescription>You log in with it, and team invites are matched to it.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {mail && !user.emailVerified && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
                <span className="min-w-0 flex-1">
                  We sent a confirmation link to <b>{user.email}</b>. Open it to confirm the address; teams can only add you once it is confirmed.
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={act(async () => {
                    const r = await api<{ alreadyVerified: boolean }>('POST', '/api/me/verify-email', {});
                    return r.alreadyVerified ? 'Already confirmed' : 'Link sent; check your inbox';
                  })}
                >
                  Send it again
                </Button>
              </div>
            )}
            <form
              className="grid gap-3"
              onSubmit={act(async () => {
                await api('POST', '/api/me/email', { email, password: emailPassword });
                setEmail('');
                setEmailPassword('');
                return mail ? 'Email changed; we sent a confirmation link to the new address' : 'Email changed';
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

        <Card className="border-destructive/25 bg-[#fff6f5] dark:bg-destructive/10">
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
    </AppShell>
  );
}
