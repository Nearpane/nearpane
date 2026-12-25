import { Check, Copy, UserMinus } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import AppShell from '@/components/AppShell';
import PlanCard from '@/components/PlanCard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ApiError, api, canManage, type Role, type User, type Workspace } from '@/lib/api';
import { tr, useT } from '@/lib/t';

interface Members {
  role: Role;
  members: { userId: string; email: string; role: Role }[];
  invites: { id: string; email: string; role: Role; expiresAt: string }[];
}

function CopyLink({ url }: { url: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-xl bg-surface-sunken p-3">
      <code className="flex-1 break-all font-mono text-xs">{url}</code>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t('common.copy')}
        onClick={async () => {
          await navigator.clipboard.writeText(url).catch(() => {});
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

export default function Team() {
  const t = useT();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [me, setMe] = useState<User | null>(null);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [data, setData] = useState<Members | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [link, setLink] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    try {
      const [{ user }, { workspaces }, members] = await Promise.all([
        api<{ user: User }>('GET', '/api/me'),
        api<{ workspaces: Workspace[] }>('GET', '/api/workspaces'),
        api<Members>('GET', `/api/workspaces/${id}/members`),
      ]);
      const w = workspaces.find((x) => x.id === id) ?? null;
      setMe(user);
      setWs(w);
      setName((n) => n || w?.name || '');
      setData(members);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return navigate(`/login`, { replace: true });
      setError((e as Error).message);
    }
  }, [id, navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  // Every action: run, show errors as a toast, reload.
  const act = (fn: () => Promise<unknown>, done?: string) => async () => {
    try {
      await fn();
      if (done) toast.success(done);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  async function invite(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ token: string }>('POST', `/api/workspaces/${id}/invites`, { email, role });
      setLink(`${location.origin}/invite/${r.token}`);
      setEmail('');
      await load();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  if (error) {
    return (
      <main className="mx-auto max-w-3xl p-6">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button variant="link" asChild className="px-0">
          <Link to="/">{t('team.back')}</Link>
        </Button>
      </main>
    );
  }
  if (!data || !ws || !me) return <div className="min-h-svh bg-background" />;

  const admin = canManage(data.role);
  const owner = data.role === 'owner';
  // Roles you can give: admins manage admins and members; owners anything.
  const assignable: Role[] = owner ? ['owner', 'admin', 'member'] : ['admin', 'member'];

  return (
    <AppShell workspaceId={id}>
      <main className="mx-auto grid max-w-3xl gap-5 px-4 py-6 sm:px-6 lg:py-8">
        <div>
          <h1 className="display text-[30px] sm:text-[34px]">{ws.name}</h1>
          <p className="text-sm text-muted-foreground">
            {t('team.intro', { role: tr(`role.${data.role}`) })}
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{t('nav.members')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            {data.members.map((m) => {
              const self = m.userId === me.id;
              const canEdit = admin && !self && (owner || m.role !== 'owner');
              return (
                <div key={m.userId} className="flex flex-wrap items-center gap-3 border-b py-2 last:border-0">
                  <span className="min-w-0 flex-1 truncate">
                    {m.email} {self && <span className="text-muted-foreground">{t('team.you')}</span>}
                  </span>
                  {canEdit ? (
                    <Select value={m.role} onValueChange={(r) => void act(() => api('PATCH', `/api/workspaces/${id}/members/${m.userId}`, { role: r }), tr('team.roleChanged'))()}>
                      <SelectTrigger size="sm" className="w-28">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {assignable.map((r) => (
                          <SelectItem key={r} value={r}>
                            {t(`role.${r}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Badge variant="outline">{t(`role.${m.role}`)}</Badge>
                  )}
                  {(canEdit || self) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive"
                      onClick={act(async () => {
                        await api('DELETE', `/api/workspaces/${id}/members/${m.userId}`, {});
                        if (self) navigate('/', { replace: true });
                      }, self ? undefined : tr('team.removed'))}
                    >
                      <UserMinus /> {t(self ? 'team.leave' : 'common.remove')}
                    </Button>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>

        {admin && (
          <Card>
            <CardHeader>
              <CardTitle>{t('team.invite')}</CardTitle>
              <CardDescription>{t('team.inviteDesc')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <form onSubmit={invite} className="flex flex-wrap gap-2">
                <Input type="email" placeholder={t('team.emailPh')} required value={email} onChange={(e) => setEmail(e.target.value)} className="min-w-52 flex-1" />
                <Select value={role} onValueChange={(r) => setRole(r as 'member' | 'admin')}>
                  <SelectTrigger className="w-28">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="member">{t('role.member')}</SelectItem>
                    <SelectItem value="admin">{t('role.admin')}</SelectItem>
                  </SelectContent>
                </Select>
                <Button type="submit" disabled={!email}>
                  {t('common.createLink')}
                </Button>
              </form>
              {link && <CopyLink url={link} />}
              {data.invites.length > 0 && (
                <div className="grid gap-1">
                  <p className="text-xs text-muted-foreground">{t('team.waiting')}</p>
                  {data.invites.map((i) => (
                    <div key={i.id} className="flex items-center gap-3 text-sm">
                      <span className="flex-1 truncate">{i.email}</span>
                      <Badge variant="outline">{t(`role.${i.role}`)}</Badge>
                      <Button variant="ghost" size="sm" onClick={act(() => api('DELETE', `/api/workspaces/${id}/invites/${i.id}`, {}), tr('team.inviteRevoked'))}>
                        {t('common.revoke')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <PlanCard key={`${id}-${data.members.length + data.invites.length}`} workspaceId={id} manage={admin} owner={owner} personal={false} />

        {admin && (
          <Card>
            <CardHeader>
              <CardTitle>{t('team.title')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(() => api('PATCH', `/api/workspaces/${id}`, { name }), tr('team.renamed'))();
                }}
              >
                <Input maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
                <Button type="submit" variant="outline" disabled={!name.trim() || name === ws.name}>
                  {t('team.rename')}
                </Button>
              </form>
              {owner &&
                (confirmDelete ? (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    {t('team.deleteConfirm', { name: ws.name })}
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={act(async () => {
                        await api('DELETE', `/api/workspaces/${id}`, {});
                        navigate('/', { replace: true });
                      })}
                    >
                      {t('team.delete')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                      {t('common.cancel')}
                    </Button>
                  </div>
                ) : (
                  <Button variant="ghost" className="w-fit text-destructive" onClick={() => setConfirmDelete(true)}>
                    {t('team.deleteDots')}
                  </Button>
                ))}
            </CardContent>
          </Card>
        )}
      </main>
    </AppShell>
  );
}
