import { LogOut } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import AppShell from '@/components/AppShell';
import { LangSwitch } from '@/components/LangSwitch';
import PlanCard from '@/components/PlanCard';
import RelayCard from '@/components/RelayCard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, api, type User, type Workspace } from '@/lib/api';
import { ago, browser } from '@/lib/format';
import { fmt, setLang, useCurrentLang } from '@/lib/i18n';
import { planLink } from '@/lib/offer';
import { tr, useT } from '@/lib/t';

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

const MIN_PASSWORD = 10;

export default function Account() {
  const t = useT();
  const lang = useCurrentLang();
  const navigate = useNavigate();
  // "Get Pro" on the pricing page leads here, by way of signing up.
  const [params, setParams] = useSearchParams();
  const wanted = params.get('plan');
  const plan = wanted === 'pro' || wanted === 'team' ? wanted : null;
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
      if (e instanceof ApiError && e.status === 401) navigate(plan ? `/signup?next=${encodeURIComponent(planLink(plan))}` : '/login?next=%2Faccount', { replace: true });
    }
  }, [navigate, plan]);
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
          <h1 className="display text-[30px] sm:text-[34px]">{t('nav.account')}</h1>
          <p className="text-sm text-muted-foreground">{user.email}</p>
        </div>

        {personal && <PlanCard workspaceId={personal.id} manage owner personal suggested={plan} onSuggestedDone={() => setParams({}, { replace: true })} />}

        <Card>
          <CardHeader className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid gap-1">
              <CardTitle className="text-base">{t('common.language')}</CardTitle>
              <CardDescription>{t('acct.languageDesc')}</CardDescription>
            </div>
            <LangSwitch lang={lang} onChange={setLang} />
          </CardHeader>
        </Card>

        <RelayCard />

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('acct.sessions')}</CardTitle>
            <CardDescription>{t('acct.sessionsDesc')}</CardDescription>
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
                          {t('acct.thisBrowser')}
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t('acct.sessionMeta', { ip: s.ip || t('acct.unknownAddr'), created: ago(s.createdAt), used: ago(s.lastUsedAt) })}
                    </div>
                  </div>
                  {!s.current && (
                    <Button size="sm" variant="outline" onClick={act(async () => (await api('DELETE', `/api/me/sessions/${s.id}`, {}), tr('acct.signedOut')))}>
                      <LogOut /> {t('acct.signOut')}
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
                  return tr('acct.signedOutOthers', { n: signedOut });
                })}
              >
                {t('acct.signOutOthers')}
              </Button>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('common.password')}</CardTitle>
            <CardDescription>{t('acct.passwordDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3"
              onSubmit={act(async () => {
                await api('POST', '/api/me/password', { current, password: next });
                setCurrent('');
                setNext('');
                return tr('acct.pwChanged');
              })}
            >
              <Field id="pw-current" label={t('acct.pwCurrent')}>
                <Input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
              </Field>
              <Field id="pw-new" label={t('acct.pwNew', { min: MIN_PASSWORD })}>
                <Input id="pw-new" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} value={next} onChange={(e) => setNext(e.target.value)} />
              </Field>
              <Button type="submit" className="justify-self-start" disabled={!current || next.length < MIN_PASSWORD}>
                {t('acct.pwChange')}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              {t('acct.email')}
              {mail && (user.emailVerified ? <Badge variant="secondary">{t('acct.confirmed')}</Badge> : <Badge variant="outline">{t('acct.notConfirmed')}</Badge>)}
            </CardTitle>
            <CardDescription>{t('acct.emailDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {mail && !user.emailVerified && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
                <span className="min-w-0 flex-1">
                  {fmt(t('acct.sentLink'), { email: <b>{user.email}</b> })}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={act(async () => {
                    const r = await api<{ alreadyVerified: boolean }>('POST', '/api/me/verify-email', {});
                    return tr(r.alreadyVerified ? 'acct.alreadyConfirmed' : 'acct.linkSent');
                  })}
                >
                  {t('acct.sendAgain')}
                </Button>
              </div>
            )}
            <form
              className="grid gap-3"
              onSubmit={act(async () => {
                await api('POST', '/api/me/email', { email, password: emailPassword });
                setEmail('');
                setEmailPassword('');
                return tr(mail ? 'acct.emailChangedMail' : 'acct.emailChanged');
              })}
            >
              <Field id="em-new" label={t('acct.newEmail')}>
                <Input id="em-new" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field id="em-pw" label={t('common.password')}>
                <Input id="em-pw" type="password" autoComplete="current-password" value={emailPassword} onChange={(e) => setEmailPassword(e.target.value)} />
              </Field>
              <Button type="submit" className="justify-self-start" disabled={!email || !emailPassword}>
                {t('acct.changeEmail')}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="border-destructive/25 bg-[#fff6f5] dark:bg-destructive/10">
          <CardHeader>
            <CardTitle className="text-base">{t('acct.delete')}</CardTitle>
            <CardDescription>{t('acct.deleteDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            {!confirmDelete ? (
              <Button variant="outline" className="text-destructive" onClick={() => setConfirmDelete(true)}>
                {t('acct.deleteMine')}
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
                <Field id="del-pw" label={t('common.password')}>
                  <Input id="del-pw" type="password" autoComplete="current-password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} />
                </Field>
                <Button type="submit" variant="destructive" disabled={!deletePassword}>
                  {t('acct.deleteForever')}
                </Button>
                <Button type="button" variant="ghost" onClick={() => setConfirmDelete(false)}>
                  {t('common.cancel')}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </main>
    </AppShell>
  );
}
