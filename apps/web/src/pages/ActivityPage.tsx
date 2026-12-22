import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import AppShell from '@/components/AppShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { type Activity, ApiError, api, type Workspace } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { type Key, tr, useT } from '@/lib/t';

const ACTIONS: Record<string, Key> = { message: 'act.message', lock: 'act.lock', 'restart-agent': 'act.restartAgent', reboot: 'act.reboot' };

/** "1 hour", "7 days": a share link's lifetime. */
export const lifetime = (hours: number) =>
  hours === 1 || hours === 8 || hours === 24 || hours === 168 ? tr(`life.${hours}`) : tr('life.hours', { n: hours });

const role = (r: string) => (r === 'owner' || r === 'admin' || r === 'member' ? tr(`role.${r}`) : r);

const planName = (p: string) => (p === 'free' || p === 'pro' || p === 'team' ? p[0].toUpperCase() + p.slice(1) : p);

/** One line per event: "alice@… renamed Build box". */
export function describe(a: Activity) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- shape depends on the kind
  const d = a.data as Record<string, any>;
  const desk = a.device?.name ?? tr('act.desktop');
  switch (a.kind) {
    case 'device.added':
      return tr('act.added', { desk });
    case 'device.removed':
      return tr('act.removed', { desk: d.name ?? desk });
    case 'device.moved':
      return tr('act.moved', { desk, from: d.from, to: d.to });
    case 'device.renamed':
      return tr('act.renamed', { from: d.from, to: d.to ?? tr('act.itsHostname') });
    case 'device.settings':
      return tr('act.settings', {
        desk,
        changes: Object.entries(d.changed ?? {})
          .map(([k, v]) => `${k}: ${v ?? tr('act.default')}`)
          .join(', '),
      });
    case 'device.tags':
      return tr('act.tags', { desk, tags: (d.tags ?? []).join(', ') || tr('act.noTags') });
    case 'device.update':
      return tr('act.update', { desk });
    case 'device.action': {
      const key = ACTIONS[d.action];
      const did = key ? tr(key, { desk, text: d.text ?? '' }) : tr('act.otherAction', { action: d.action, desk });
      return did + (d.ok ? '' : tr('act.failed', { error: d.error ?? tr('act.error') }));
    }
    case 'session.disconnected':
      return tr('act.disconnected', { who: d.who, desk });
    case 'share.created':
      return tr('act.shareCreated', { label: d.label, desk, time: lifetime(d.hours) });
    case 'share.revoked':
      return tr('act.shareRevoked', { label: d.label, desk });
    case 'member.invited':
      return tr('act.invited', { email: d.email, role: role(d.role) });
    case 'member.joined':
      return tr('act.joined', { role: role(d.role) });
    case 'member.role':
      return tr('act.role', { email: d.email, role: role(d.role), from: role(d.from) });
    case 'member.removed':
      return tr('act.memberRemoved', { email: d.email });
    case 'member.left':
      return tr('act.left');
    case 'invite.revoked':
      return tr('act.inviteRevoked', { email: d.email });
    case 'workspace.renamed':
      return tr('act.wsRenamed', { name: d.name });
    case 'workspace.plan':
      return tr('act.plan', { from: planName(d.from), to: planName(d.to) });
    default:
      return a.kind;
  }
}

export default function ActivityPage() {
  const t = useT();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [items, setItems] = useState<Activity[] | null>(null);
  const [more, setMore] = useState(false);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(
    async (before?: string) => {
      try {
        const { activity } = await api<{ activity: Activity[] }>('GET', `/api/workspaces/${id}/activity${before ? `?before=${before}` : ''}`);
        setItems((cur) => (before ? [...(cur ?? []), ...activity] : activity));
        setMore(activity.length === 50);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true });
        setError((e as Error).message);
      }
    },
    [id, navigate],
  );
  useEffect(() => {
    void load();
    api<{ workspaces: Workspace[] }>('GET', '/api/workspaces').then(({ workspaces }) => setWorkspace(workspaces.find((w) => w.id === id) ?? null), () => {});
  }, [id, load]);

  return (
    <AppShell workspaceId={id}>
      <main className="mx-auto max-w-3xl px-4 py-6 sm:px-6 lg:py-8">
        <h1 className="display text-[30px] sm:text-[34px]">{t('nav.activity')}</h1>
        <p className="mb-4 text-sm text-muted-foreground">{workspace ? (workspace.personal ? t('act.personal') : workspace.name) : ''}</p>
        {error && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {error}
          </p>
        )}
        <Card>
          <CardContent>
            {items === null ? (
              <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
            ) : items.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('common.nothingYet')}</p>
            ) : (
              <ul className="divide-y">
                {items.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="font-medium">{a.actor ?? t('common.someone')}</span> {describe(a)}
                    </span>
                    <span className="text-xs text-muted-foreground">{dateTime(a.at)}</span>
                  </li>
                ))}
              </ul>
            )}
            {items && more && (
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => load(items[items.length - 1].id)}>
                {t('common.showOlder')}
              </Button>
            )}
          </CardContent>
        </Card>
      </main>
    </AppShell>
  );
}
