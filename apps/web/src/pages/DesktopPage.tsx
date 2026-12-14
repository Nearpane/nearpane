import { ArrowLeft, Check, Copy, Link2, Lock, MessageSquare, Power, RotateCw, Settings2, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import AppShell from '@/components/AppShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ApiError, api, canManage, type Connection, type Device, type Share, type Workspace, versionText } from '@/lib/api';
import { ago, browser, bytes, dateTime, duration, since, who } from '@/lib/format';
import SettingsDialog from './SettingsDialog';

const REFRESH_MS = 5000;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right break-words">{children}</span>
    </div>
  );
}

/** A used/total bar, e.g. memory. */
function Meter({ used, total }: { used?: number; total?: number }) {
  if (!total || used === undefined) return <>—</>;
  const pct = Math.min(100, Math.round((used / total) * 100));
  return (
    <span className="inline-flex items-center gap-2">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
        <span className={`block h-full rounded-full ${pct > 90 ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
      </span>
      {bytes(used)} / {bytes(total)}
    </span>
  );
}

function statusOf(d: Device) {
  if (!d.online) return { dot: 'bg-muted-foreground/50', text: 'Offline' };
  if (d.active) return { dot: 'bg-tally', text: 'In use' };
  return { dot: 'bg-online', text: 'Online' };
}

export default function DesktopPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [device, setDevice] = useState<Device | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState('overview');

  const refresh = useCallback(async () => {
    try {
      setDevice((await api<{ device: Device }>('GET', `/api/devices/${id}`)).device);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return navigate(`/login?next=${encodeURIComponent(`/desktops/${id}`)}`, { replace: true });
      setError((e as Error).message);
    }
  }, [id, navigate]);

  useEffect(() => {
    void refresh();
    api<{ workspaces: Workspace[] }>('GET', '/api/workspaces').then(({ workspaces }) => setWorkspaces(workspaces), () => {});
    const t = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(t);
  }, [refresh]);

  if (!device) {
    return (
      <div className="min-h-svh bg-background p-6">
        <BackLink />
        {error && (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  }

  const st = statusOf(device);
  const manage = canManage(device.role);
  const linkOnly = device.info.access === 'link';

  return (
    <AppShell workspaceId={device.workspace.id}>
      <main className="mx-auto max-w-[1100px] px-4 pt-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8">
        <BackLink />
        <div className="panel mt-3 mb-5 flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className={`size-2.5 shrink-0 rounded-full max-sm:hidden ${st.dot}`} aria-hidden />
              <h1 className="display max-w-full truncate text-[28px] sm:text-[34px]">{device.name}</h1>
              {linkOnly && <Badge variant="outline">Link only</Badge>}
              {device.tags.map((t) => (
                <Badge key={t} variant="secondary">
                  {t}
                </Badge>
              ))}
            </div>
            <p className="mt-1 text-sm text-muted-foreground sm:pl-5">
              {!device.online
                ? `Offline · last seen ${ago(device.lastSeen)}`
                : device.active && device.viewers[0]
                  ? `In use by ${who(device.viewers[0])} for ${since(device.viewers[0].since)}`
                  : `${st.text}${device.onlineSince ? ` for ${since(device.onlineSince)}` : ''}`}
              {' · '}
              {device.workspace.name}
            </p>
          </div>
          <div className="flex gap-2 max-sm:hidden">
            <Button variant="outline" size="lg" onClick={() => setEditing(true)}>
              <Settings2 /> {manage ? 'Settings' : 'Details'}
            </Button>
            <Button
              variant="live"
              size="lg"
              disabled={!device.online || linkOnly}
              title={linkOnly ? 'Link only: open it with its connect link' : device.online ? undefined : 'Offline'}
              onClick={() => window.open(`/c/${device.id}`, `rdesk-${device.id}`)}
            >
              Connect
            </Button>
          </div>
        </div>
        {error && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {error}
          </p>
        )}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="max-sm:-mx-4 max-sm:w-[calc(100%+2rem)] max-sm:justify-start max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none]">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="sessions">
              Sessions{device.viewers.length ? ` (${device.viewers.length})` : ''}
            </TabsTrigger>
            {manage && <TabsTrigger value="sharing">Sharing</TabsTrigger>}
            {manage && <TabsTrigger value="actions">Actions</TabsTrigger>}
          </TabsList>
          <TabsContent value="overview" className="mt-4">
            <Overview device={device} />
          </TabsContent>
          <TabsContent value="sessions" className="mt-4">
            <Sessions device={device} manage={manage} onChange={refresh} />
          </TabsContent>
          {manage && (
            <TabsContent value="sharing" className="mt-4">
              <Sharing device={device} />
            </TabsContent>
          )}
          {manage && (
            <TabsContent value="actions" className="mt-4">
              <Actions device={device} />
            </TabsContent>
          )}
        </Tabs>

        {/* On a phone the two main actions sit at the bottom, in reach of a thumb. */}
        <div className="sticky bottom-0 z-10 -mx-4 mt-6 grid grid-cols-[auto_1fr] gap-2.5 border-t border-line bg-canvas/90 px-4 backdrop-blur-md pt-3 pb-[max(16px,env(safe-area-inset-bottom))] sm:hidden">
          {manage ? (
            <Button variant="outline" className="h-[52px] px-5" onClick={() => setTab('sharing')}>
              <Link2 /> Share
            </Button>
          ) : (
            <Button variant="outline" className="h-[52px] px-5" onClick={() => setEditing(true)}>
              <Settings2 /> Details
            </Button>
          )}
          <Button
            variant="live"
            className="h-[52px] text-base"
            disabled={!device.online || linkOnly}
            onClick={() => window.open(`/c/${device.id}`, `rdesk-${device.id}`)}
          >
            Connect →
          </Button>
        </div>
        <div className="h-6 max-sm:hidden" />
      </main>
      <SettingsDialog
        device={editing ? device : null}
        workspaces={workspaces}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          void refresh();
        }}
      />
    </AppShell>
  );
}

function BackLink() {
  return (
    <Button variant="ghost" size="sm" asChild className="-ml-2">
      <Link to="/">
        <ArrowLeft /> Desktops
      </Link>
    </Button>
  );
}

function Overview({ device: d }: { device: Device }) {
  const s = d.info.system ?? {};
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {d.online && d.info.signedOut && !d.active ? (
        <Card className="md:col-span-2 grid h-40 place-items-center bg-black text-center">
          <div className="grid gap-1">
            <p className="font-medium text-white/80">Signed out</p>
            <p className="text-sm text-white/60">Nobody is signed in. Connecting starts a new desktop session.</p>
          </div>
        </Card>
      ) : d.thumbnailAt && (
        <Card className="md:col-span-2 py-0 overflow-hidden">
          <img
            src={`/api/devices/${d.id}/thumbnail?t=${encodeURIComponent(d.thumbnailAt)}`}
            alt={`Screen of ${d.name}`}
            className="max-h-80 w-full bg-black object-contain"
          />
          <p className="px-4 pb-3 text-xs text-muted-foreground">Screen preview, {ago(d.thumbnailAt)}</p>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">System</CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          <Row label="Operating system">{[s.osName, s.osVersion].filter(Boolean).join(' ') || d.info.os || '—'}</Row>
          {s.kernel && <Row label="Kernel">{s.kernel}</Row>}
          <Row label="Processor">{s.cpu ? `${s.cpu}${s.cores ? ` · ${s.cores} cores` : ''}` : '—'}</Row>
          <Row label="Memory">
            <Meter used={s.memUsed} total={s.memTotal} />
          </Row>
          <Row label="Disk">
            <Meter used={s.diskTotal !== undefined && s.diskFree !== undefined ? s.diskTotal - s.diskFree : undefined} total={s.diskTotal} />
          </Row>
          <Row label="Up for">{s.uptime !== undefined ? duration(s.uptime) : '—'}</Row>
          {s.user && <Row label="Signed in">{s.user}</Row>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Agent and network</CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          <Row label="Hostname">{d.info.hostname ?? '—'}</Row>
          <Row label="Screen">
            {[d.info.desktop, d.info.screen ? `${d.info.screen[0]}×${d.info.screen[1]}` : null].filter(Boolean).join(' · ') || '—'}
            {d.info.notice && <div className="mt-1 text-sm text-amber-600 dark:text-amber-400">{d.info.notice}</div>}
          </Row>
          <Row label="Local addresses">{s.ips?.length ? s.ips.join(', ') : '—'}</Row>
          <Row label="Public address">{d.agentIp ?? '—'}</Row>
          <Row label="Agent">
            {versionText(d.info) ?? '—'}
            {d.update.available && <span className="text-muted-foreground"> (update: {versionText(d.update.latest!)})</span>}
          </Row>
          <Row label="Access">{d.info.access === 'link' ? 'Connect link only' : 'Account members and the connect link'}</Row>
          <Row label="Device id">
            <code className="text-xs">{d.id}</code>
          </Row>
        </CardContent>
      </Card>
      {!d.info.system && d.online && (
        <p className="text-xs text-muted-foreground md:col-span-2">This agent doesn’t report system details yet; update it to see them.</p>
      )}
    </div>
  );
}

function Sessions({ device: d, manage, onChange }: { device: Device; manage: boolean; onChange: () => void }) {
  const [history, setHistory] = useState<Connection[] | null>(null);
  const [more, setMore] = useState(true);
  const live = d.viewers.map((v) => v.sid).join();

  const load = useCallback(
    async (before?: string) => {
      const { connections } = await api<{ connections: Connection[] }>(
        'GET',
        `/api/devices/${d.id}/connections${before ? `?before=${encodeURIComponent(before)}` : ''}`,
      );
      setHistory((h) => (before ? [...(h ?? []), ...connections] : connections));
      setMore(connections.length === 50);
    },
    [d.id],
  );
  // Reload when someone connects or leaves.
  useEffect(() => {
    void load().catch(() => {});
  }, [load, live]);

  async function disconnect(sid: string) {
    try {
      await api('DELETE', `/api/devices/${d.id}/sessions/${sid}`, {});
      toast.success('Disconnected');
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Connected now</CardTitle>
        </CardHeader>
        <CardContent>
          {d.viewers.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nobody.</p>
          ) : (
            <ul className="divide-y">
              {d.viewers.map((v) => (
                <li key={v.sid} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 text-sm">
                    <div className="font-medium">{who(v)}</div>
                    <div className="text-xs text-muted-foreground">
                      {browser(v.userAgent)} · {v.ip} · for {since(v.since)}
                    </div>
                  </div>
                  {manage && (
                    <Button size="sm" variant="outline" onClick={() => disconnect(v.sid)}>
                      <X /> Disconnect
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">History</CardTitle>
        </CardHeader>
        <CardContent>
          {history === null ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No sessions yet.</p>
          ) : (
            <ul className="divide-y">
              {history.map((c) => (
                <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium">{who(c)}</div>
                    <div className="text-xs text-muted-foreground">
                      {browser(c.userAgent)} · {c.ip}
                      {c.path === 'relay' ? ` · via relay, ${bytes(c.bytes)}` : c.path === 'direct' ? ' · direct' : ''}
                      {c.endReason && c.endReason !== 'closed' ? ` · ${c.endReason}` : ''}
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {dateTime(c.startedAt)} · {c.endedAt ? since(c.startedAt, c.endedAt) : 'now'}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {history && more && (
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => load(history[history.length - 1]?.startedAt)}>
              Show older
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const LIFETIMES = [
  { hours: 1, label: '1 hour' },
  { hours: 8, label: '8 hours' },
  { hours: 24, label: '1 day' },
  { hours: 168, label: '7 days' },
];

function Sharing({ device: d }: { device: Device }) {
  const [shares, setShares] = useState<Share[] | null>(null);
  const [label, setLabel] = useState('');
  const [hours, setHours] = useState('8');
  const [created, setCreated] = useState<{ url: string; label: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setShares((await api<{ shares: Share[] }>('GET', `/api/devices/${d.id}/shares`)).shares);
  }, [d.id]);
  useEffect(() => {
    void load().catch(() => {});
  }, [load, d.viewers.length]);

  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      const { share } = await api<{ share: { token: string; label: string } }>('POST', `/api/devices/${d.id}/shares`, { label, hours: Number(hours) });
      setCreated({ url: `${location.origin}/s/${share.token}`, label: share.label });
      setCopied(false);
      setLabel('');
      void load();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function revoke(id: string) {
    try {
      await api('DELETE', `/api/devices/${d.id}/shares/${id}`, {});
      toast.success('Link revoked');
      void load();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  if (d.info.access === 'link') {
    return (
      <p className="text-sm text-muted-foreground">
        This desktop accepts only its own connect link (set on that machine with <code>rdesk-agent access link-only</code>), so share links can’t work.
      </p>
    );
  }

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">New share link</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-3 text-sm text-muted-foreground">
            Anyone with the link can see and control this desktop until it expires, without an account. Revoke it to end their session.
          </p>
          <form onSubmit={create} className="flex flex-wrap items-end gap-2">
            <div className="grid min-w-48 flex-1 gap-1.5">
              <Label htmlFor="share-label">For</Label>
              <Input id="share-label" placeholder="e.g. Support call with Sam" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label>Expires after</Label>
              <Select value={hours} onValueChange={setHours}>
                <SelectTrigger className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LIFETIMES.map((l) => (
                    <SelectItem key={l.hours} value={String(l.hours)}>
                      {l.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" disabled={!label.trim()}>
              <Link2 /> Create link
            </Button>
          </form>
          {created && (
            <div className="mt-3 rounded-lg border bg-muted/40 p-3">
              <p className="mb-2 text-xs text-muted-foreground">Link for “{created.label}” (shown once; copy it now):</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all text-xs">{created.url}</code>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(created.url).then(() => setCopied(true));
                  }}
                >
                  {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Links</CardTitle>
        </CardHeader>
        <CardContent>
          {!shares?.length ? (
            <p className="text-sm text-muted-foreground">None.</p>
          ) : (
            <ul className="divide-y">
              {shares.map((s) => {
                const expired = new Date(s.expiresAt) <= new Date();
                const state = s.revokedAt ? 'Revoked' : expired ? 'Expired' : `Expires ${dateTime(s.expiresAt)}`;
                return (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0 text-sm">
                      <div className="font-medium">
                        {s.label}
                        {s.viewing > 0 && (
                          <Badge variant="secondary" className="ml-2">
                            In use
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {state} · {s.sessions} session{s.sessions === 1 ? '' : 's'} · by {s.createdBy ?? 'someone'}
                      </div>
                    </div>
                    {!s.revokedAt && !expired && (
                      <Button size="sm" variant="outline" onClick={() => revoke(s.id)}>
                        Revoke
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const ACTIONS = [
  { action: 'message', icon: MessageSquare, label: 'Send a message', detail: 'Shows a message to whoever is at the desktop.' },
  { action: 'lock', icon: Lock, label: 'Lock the screen', detail: 'Locks the signed-in session; viewers then see the lock screen.' },
  { action: 'restart-agent', icon: RotateCw, label: 'Restart the agent', detail: 'Ends sessions; the agent is back within seconds.' },
  { action: 'reboot', icon: Power, label: 'Restart the computer', detail: 'Restarts the whole machine. Unsaved work there is lost.' },
] as const;

function Actions({ device: d }: { device: Device }) {
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState<(typeof ACTIONS)[number] | null>(null);
  const [text, setText] = useState('');
  const can = new Set(d.info.actions ?? []);

  async function run(action: string, body: object = {}) {
    setBusy(action);
    try {
      await api('POST', `/api/devices/${d.id}/actions`, { action, ...body });
      toast.success('Done');
      setConfirm(null);
      setText('');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {ACTIONS.map((a) => {
          const supported = can.has(a.action);
          return (
            <Card key={a.action} className="py-4">
              <CardContent className="flex items-start gap-3">
                <a.icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{a.label}</div>
                  <p className="text-xs text-muted-foreground">
                    {supported ? a.detail : d.online ? 'Not available on this desktop (its agent or platform doesn’t support it).' : 'The desktop is offline.'}
                  </p>
                </div>
                <Button size="sm" variant="outline" disabled={!d.online || !supported || !!busy} onClick={() => setConfirm(a)}>
                  {a.action === 'message' ? 'Write…' : 'Run…'}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>
      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (confirm) void run(confirm.action, confirm.action === 'message' ? { text } : {});
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {confirm?.label} · {d.name}
              </DialogTitle>
              <DialogDescription>{confirm?.detail}</DialogDescription>
            </DialogHeader>
            {confirm?.action === 'message' && (
              <textarea
                autoFocus
                maxLength={500}
                rows={4}
                className="w-full rounded-md border bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                placeholder="e.g. I’m installing updates on this machine, back in 10 minutes."
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant={confirm?.action === 'reboot' ? 'destructive' : 'default'}
                disabled={!!busy || (confirm?.action === 'message' && !text.trim())}
              >
                {confirm?.action === 'message' ? 'Send' : confirm?.label}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
