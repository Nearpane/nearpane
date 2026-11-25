import { Plus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import AppShell, { useShell, wsLabel } from '@/components/AppShell';
import { Button } from '@/components/ui/button';
import { type Activity, ApiError, api, canManage, type Device } from '@/lib/api';
import { ago, browser, since, who } from '@/lib/format';
import { describe } from './ActivityPage';
import AddDesktopDialog from './AddDesktopDialog';
import DeviceBrowser, { status } from './DeviceBrowser';
import SettingsDialog from './SettingsDialog';


const REFRESH_MS = 5000;
const ACTIVITY_MS = 30000;

export default function Dashboard() {
  return (
    <AppShell>
      <Desktops />
    </AppShell>
  );
}

function Readout({ label, dot, accent, wide, children }: { label: string; dot?: string; accent?: boolean; wide?: boolean; children: ReactNode }) {
  return (
    <div
      className={`grid min-w-0 flex-[1_1_96px] gap-1 px-3 py-2.5 sm:flex-[1_1_150px] sm:gap-2 sm:px-5 sm:py-4 ${wide ? 'max-sm:hidden' : ''} ${accent ? 'bg-tally text-on-tally' : 'bg-surface'}`}
    >
      <span className={`flex items-center gap-2 kicker max-sm:text-[10px] ${accent ? 'text-on-tally' : 'text-ink-muted'}`}>
        {dot && <span className={`size-2 rounded-full ${dot}`} aria-hidden />}
        {label}
      </span>
      <span className="display text-[34px] leading-none tabular-nums sm:text-5xl">{children}</span>
    </div>
  );
}

function Desktops() {
  const navigate = useNavigate();
  const { current, workspaces, reloadWorkspaces } = useShell();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [activity, setActivity] = useState<Activity[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Device | null>(null);
  const known = useRef<Set<string> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { devices } = await api<{ devices: Device[] }>('GET', `/api/devices?workspace=${current.id}`);
      setDevices(devices);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true });
      setError(`Couldn't load desktops: ${(e as Error).message}`);
    }
  }, [navigate, current.id]);

  const loadActivity = useCallback(async () => {
    try {
      const { activity } = await api<{ activity: Activity[] }>('GET', `/api/workspaces/${current.id}/activity`);
      setActivity(activity.slice(0, 6));
    } catch {
      setActivity([]);
    }
  }, [current.id]);

  useEffect(() => {
    setDevices(null);
    setActivity(null);
    void refresh();
    void loadActivity();
    const t = setInterval(() => void refresh(), REFRESH_MS);
    const a = setInterval(() => void loadActivity(), ACTIVITY_MS);
    return () => {
      clearInterval(t);
      clearInterval(a);
    };
  }, [refresh, loadActivity]);

  function openAdd() {
    known.current = new Set((devices ?? []).map((d) => d.id));
    setAdding(true);
  }
  // A desktop that appeared while "Add desktop" was open.
  const joined = adding && known.current ? (devices ?? []).find((d) => !known.current!.has(d.id)) : undefined;

  async function disconnect(d: Device, sid: string) {
    try {
      await api('DELETE', `/api/devices/${d.id}/sessions/${sid}`, {});
      void refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const manage = canManage(current.role);
  const list = devices ?? [];
  const count = (k: string) => list.filter((d) => status(d).key === k).length;
  const live = list.flatMap((d) => d.viewers.map((v) => ({ d, v })));
  const updates = list.filter((d) => d.update?.available).length;

  return (
    <main className="mx-auto grid max-w-[1440px] gap-3.5 px-4 pt-4 pb-0 sm:gap-6 sm:px-6 sm:py-6 lg:px-8 lg:py-8">
      <div className="flex flex-wrap items-end gap-4">
        <div className="grid min-w-0 flex-1 gap-1">
          <span className="kicker text-ink-muted uppercase">
            {wsLabel(current)} · {list.length} desktop{list.length === 1 ? '' : 's'}
          </span>
          <h1 className="display text-[44px] sm:text-6xl">Desktops</h1>
        </div>
        {manage && (
          <Button size="lg" variant="live" className="h-11 text-base max-sm:hidden" onClick={openAdd}>
            <Plus /> Add desktop
          </Button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {devices && devices.length > 0 && (
        <section aria-label="Status" className="flex flex-wrap gap-px overflow-hidden border-2 border-ink bg-ink">
          <Readout label="Online" dot="bg-online">
            {count('online') + count('in-use')}
            <span className="text-sm tracking-normal text-ink-muted sm:text-base"> / {list.length}</span>
          </Readout>
          <Readout label="In use" dot={live.length > 0 ? 'bg-on-tally' : 'bg-tally'} accent={live.length > 0}>
            {count('in-use')}
          </Readout>
          <Readout label="Offline" dot="bg-line-strong">
            <span className="text-ink-muted">{count('offline')}</span>
          </Readout>
          <Readout wide label="Viewers now">{live.length}</Readout>
          <Readout wide label="Updates">{updates ? updates : <span className="text-ink-muted">0</span>}</Readout>
        </section>
      )}

      <div className="flex flex-wrap items-start gap-6">
        <section aria-label="Desktops" className="min-w-0 flex-[999_1_640px]">
          {devices === null ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-4" aria-hidden>
              {[0, 1, 2].map((i) => (
                <div key={i} className="aspect-[16/13] animate-pulse rounded-xl border border-line bg-surface" />
              ))}
            </div>
          ) : devices.length === 0 ? (
            <Empty manage={manage} personal={current.personal} onAdd={openAdd} />
          ) : (
            <DeviceBrowser devices={devices} onSettings={setEditing} />
          )}
        </section>

        <aside className="grid min-w-0 flex-[1_1_300px] gap-4">
          <section aria-label="Live now" className="overflow-hidden border-2 border-ink bg-surface">
            <div className="flex items-center gap-2 px-4 py-3.5">
              <span
                className={`size-2 rounded-full ${live.length ? 'bg-tally shadow-[0_0_0_3px_color-mix(in_srgb,var(--tally)_25%,transparent)]' : 'bg-line-strong'}`}
                aria-hidden
              />
              <h2 className="text-base font-semibold">Live now</h2>
              <span className="flex-1" />
              <span className="kicker text-ink-muted uppercase">
                {live.length} session{live.length === 1 ? '' : 's'}
              </span>
            </div>
            {live.length === 0 ? (
              <p className="border-t border-line px-4 py-4 text-sm text-ink-muted">Nobody is connected right now.</p>
            ) : (
              live.map(({ d, v }) => (
                <div key={v.sid} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2.5 border-t border-line px-4 py-3">
                  <span className="grid size-7 place-items-center rounded-full border border-line bg-surface-sunken text-[11px] font-semibold uppercase">
                    {(v.email ?? '··').slice(0, 2)}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">
                      {who(v)} on{' '}
                      <Link to={`/desktops/${d.id}`} className="hover:underline">
                        {d.name}
                      </Link>
                    </div>
                    <div className="truncate font-mono text-xs text-ink-muted">
                      {browser(v.userAgent)} · {since(v.since)}
                    </div>
                  </div>
                  {canManage(d.role) && (
                    <Button variant="ghost" size="sm" className="text-danger hover:text-danger" onClick={() => disconnect(d, v.sid)}>
                      End
                    </Button>
                  )}
                </div>
              ))
            )}
          </section>

          <section aria-label="Recent activity" className="overflow-hidden border-2 border-ink bg-surface">
            <div className="flex items-center px-4 py-3.5">
              <h2 className="text-base font-semibold">Activity</h2>
              <span className="flex-1" />
              <Link to={`/activity/${current.id}`} className="text-sm text-ink-muted hover:text-ink">
                All
              </Link>
            </div>
            {activity === null ? null : activity.length === 0 ? (
              <p className="border-t border-line px-4 py-4 text-sm text-ink-muted">Nothing yet.</p>
            ) : (
              activity.map((a) => (
                <div key={a.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-t border-line px-4 py-3 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{a.actor ?? 'Someone'}</span> <span className="text-ink-muted">{describe(a)}</span>
                  </span>
                  <span className="font-mono text-xs text-ink-muted">{ago(a.at)}</span>
                </div>
              ))
            )}
          </section>
        </aside>
      </div>

      {manage && (
        <div className="sticky bottom-0 z-10 -mx-4 border-t-2 border-line bg-canvas px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] sm:hidden">
          <Button variant="live" className="h-[52px] w-full text-base" onClick={openAdd}>
            <Plus /> Add desktop
          </Button>
        </div>
      )}
      {!manage && <div className="h-4 sm:hidden" />}

      <AddDesktopDialog open={adding} onOpenChange={setAdding} joined={joined} workspaceId={current.id} />
      <SettingsDialog
        device={editing}
        workspaces={workspaces}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void refresh();
          void reloadWorkspaces();
        }}
      />
    </main>
  );
}

function Empty({ manage, personal, onAdd }: { manage: boolean; personal: boolean; onAdd: () => void }) {
  const c = 'absolute size-5 border-ink-muted';
  return (
    <div className="relative grid place-items-center gap-3 rounded-xl px-6 py-16 text-center">
      <span className={`${c} top-0 left-0 border-t-2 border-l-2`} aria-hidden />
      <span className={`${c} top-0 right-0 border-t-2 border-r-2`} aria-hidden />
      <span className={`${c} bottom-0 left-0 border-b-2 border-l-2`} aria-hidden />
      <span className={`${c} right-0 bottom-0 border-r-2 border-b-2`} aria-hidden />
      <h2 className="text-lg font-semibold">No desktops {personal ? 'yet' : 'in this team yet'}</h2>
      <p className="max-w-md text-sm text-ink-muted">
        {manage ? 'Install the agent on a machine with a token from Add desktop, or move one here from its settings.' : 'An admin or owner of this team can add desktops.'}
      </p>
      {manage && (
        <Button onClick={onAdd}>
          <Plus /> Add desktop
        </Button>
      )}
    </div>
  );
}
