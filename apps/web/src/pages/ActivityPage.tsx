import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { type Activity, ApiError, api, type Workspace } from '@/lib/api';
import { dateTime } from '@/lib/format';

const HOURS: Record<number, string> = { 1: '1 hour', 8: '8 hours', 24: '1 day', 168: '7 days' };
const ACTION_NAMES: Record<string, string> = { message: 'sent a message to', lock: 'locked', 'restart-agent': 'restarted the agent on', reboot: 'restarted' };

/** One line per event: "alice@… renamed Build box". */
function describe(a: Activity) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- shape depends on the kind
  const d = a.data as Record<string, any>;
  const desk = a.device?.name ?? 'a desktop';
  switch (a.kind) {
    case 'device.added':
      return `added ${desk}`;
    case 'device.removed':
      return `removed ${d.name ?? desk}`;
    case 'device.moved':
      return `moved ${desk} from ${d.from} to ${d.to}`;
    case 'device.renamed':
      return `renamed ${d.from} to ${d.to ?? 'its hostname'}`;
    case 'device.settings':
      return `changed settings of ${desk} (${Object.entries(d.changed ?? {})
        .map(([k, v]) => `${k}: ${v ?? 'default'}`)
        .join(', ')})`;
    case 'device.tags':
      return `tagged ${desk}: ${(d.tags ?? []).join(', ') || 'no tags'}`;
    case 'device.update':
      return `asked ${desk} to update`;
    case 'device.action':
      return `${ACTION_NAMES[d.action] ?? d.action} ${desk}${d.action === 'message' ? `: “${d.text}”` : ''}${d.ok ? '' : ` (failed: ${d.error ?? 'error'})`}`;
    case 'session.disconnected':
      return `disconnected ${d.who} from ${desk}`;
    case 'share.created':
      return `created share link “${d.label}” for ${desk} (${HOURS[d.hours] ?? `${d.hours} h`})`;
    case 'share.revoked':
      return `revoked share link “${d.label}” for ${desk}`;
    case 'member.invited':
      return `invited ${d.email} as ${d.role}`;
    case 'member.joined':
      return `joined as ${d.role}`;
    case 'member.role':
      return `made ${d.email} ${d.role} (was ${d.from})`;
    case 'member.removed':
      return `removed ${d.email}`;
    case 'member.left':
      return 'left the team';
    case 'invite.revoked':
      return `revoked the invite for ${d.email}`;
    case 'workspace.renamed':
      return `renamed the team to ${d.name}`;
    default:
      return a.kind;
  }
}

export default function ActivityPage() {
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
    <div className="min-h-svh bg-background">
      <main className="mx-auto max-w-3xl px-5 py-6">
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to="/">
            <ArrowLeft /> Desktops
          </Link>
        </Button>
        <h1 className="mt-3 text-2xl font-semibold">Activity</h1>
        <p className="mb-4 text-sm text-muted-foreground">{workspace ? (workspace.personal ? 'Your personal workspace' : workspace.name) : ''}</p>
        {error && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {error}
          </p>
        )}
        <Card>
          <CardContent>
            {items === null ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : items.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing yet.</p>
            ) : (
              <ul className="divide-y">
                {items.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="font-medium">{a.actor ?? 'Someone'}</span> {describe(a)}
                    </span>
                    <span className="text-xs text-muted-foreground">{dateTime(a.at)}</span>
                  </li>
                ))}
              </ul>
            )}
            {items && more && (
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => load(items[items.length - 1].id)}>
                Show older
              </Button>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
