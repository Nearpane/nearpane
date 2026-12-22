import { Plus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import AppShell, { useShell, wsLabel } from '@/components/AppShell';
import { Button } from '@/components/ui/button';
import { type Activity, ApiError, api, canManage, type Device } from '@/lib/api';
import { ago, browser, since, who } from '@/lib/format';
import { fmt } from '@/lib/i18n';
import { tr, useT } from '@/lib/t';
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
      className={`grid min-w-0 flex-[1_1_96px] gap-1.5 rounded-2xl border px-3.5 py-3 sm:flex-[1_1_150px] sm:gap-2.5 sm:px-5 sm:py-4 ${wide ? 'max-sm:hidden' : ''} ${accent ? 'border-tally bg-tally text-on-tally' : 'border-line bg-surface'}`}
    >
      <span className={`flex items-center gap-2 kicker max-sm:text-[11px] ${accent ? 'text-on-tally/75' : ''}`}>
        {dot && <span className={`size-2 rounded-full ${dot}`} aria-hidden />}
        {label}
      </span>
      <span className="display text-[28px] leading-none tabular-nums sm:text-4xl">{children}</span>
    </div>
  );
}

function Desktops() {
  const t = useT();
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
      setError(tr('dash.loadError', { error: (e as Error).message }));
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
    <main className="mx-auto grid max-w-[1360px] gap-4 px-4 pt-5 pb-0 sm:gap-6 sm:px-6 sm:py-8 lg:px-8">
      <div className="flex flex-wrap items-end gap-4">
        <div className="grid min-w-0 flex-1 gap-1">
          <h1 className="display text-[30px] sm:text-[34px]">{t('nav.desktops')}</h1>
          <p className="text-sm text-ink-muted sm:text-[15px]">
            {wsLabel(current)} · {t('dash.count', { n: list.length })}
            {devices && devices.length > 0 && t('dash.online', { n: count('online') + count('in-use') })}
          </p>
        </div>
        {manage && (
          <Button size="lg" variant="live" className="max-sm:hidden" onClick={openAdd}>
            <Plus /> {t('dash.add')}
          </Button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {devices && devices.length > 0 && (
        <section aria-label={t('dash.status')} className="flex flex-wrap gap-2.5 sm:gap-4">
          <Readout label={t('status.online')} dot="bg-online">
            {count('online') + count('in-use')}
            <span className="text-sm font-medium tracking-normal text-ink-muted"> / {list.length}</span>
          </Readout>
          <Readout label={t('status.inUse')} dot={live.length > 0 ? 'bg-on-tally' : 'bg-tally'} accent={live.length > 0}>
            {count('in-use')}
          </Readout>
          <Readout label={t('status.offline')} dot="bg-line-strong">
            <span className="text-ink-muted">{count('offline')}</span>
          </Readout>
          <Readout wide label={t('dash.viewersNow')}>{live.length}</Readout>
          <Readout wide label={t('dash.updates')}>{updates ? updates : <span className="text-ink-muted">0</span>}</Readout>
        </section>
      )}

      <div className="flex flex-wrap items-start gap-6">
        <section aria-label={t('nav.desktops')} className="min-w-0 flex-[999_1_640px]">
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
          <section aria-label={t('dash.liveNow')} className="rounded-2xl bg-[#111113] p-1.5 pb-2 text-[#f4f4f4]">
            <div className="flex items-center gap-2.5 px-3 pt-3 pb-1.5">
              <span className={`size-2 rounded-full ${live.length ? 'live-pulse bg-tally' : 'bg-[#3e3e44]'}`} aria-hidden />
              <h2 className="text-[15px] font-bold">{t('dash.liveNow')}</h2>
              <span className="flex-1" />
              <span className="text-xs text-[#8a8a90]">{t('dash.sessions', { n: live.length })}</span>
            </div>
            {live.length === 0 ? (
              <p className="mt-1.5 rounded-xl bg-[#1b1b1e] px-3.5 py-3.5 text-sm text-[#8a8a90]">{t('dash.nobody')}</p>
            ) : (
              live.map(({ d, v }) => (
                <div key={v.sid} className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-xl bg-[#1b1b1e] px-3.5 py-3">
                  <span className="grid size-8 place-items-center rounded-full bg-[#2e2e33] text-[11px] font-bold uppercase">
                    {(v.email ?? '··').slice(0, 2)}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">
                      {fmt(t('dash.whoOn'), {
                        who: who(v),
                        desk: (
                          <Link to={`/desktops/${d.id}`} className="hover:underline">
                            {d.name}
                          </Link>
                        ),
                      })}
                    </div>
                    <div className="truncate font-mono text-xs text-[#8a8a90]">
                      {browser(v.userAgent)} · {since(v.since)}
                    </div>
                  </div>
                  {canManage(d.role) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="border border-[#2e2e33] text-[#ff8a80] hover:bg-[#26262a] hover:text-[#ff8a80]"
                      onClick={() => disconnect(d, v.sid)}
                    >
                      {t('dash.end')}
                    </Button>
                  )}
                </div>
              ))
            )}
          </section>

          <section aria-label={t('dash.recent')} className="panel px-1.5 pt-2 pb-1.5">
            <div className="flex items-center px-3 pt-2 pb-1.5">
              <h2 className="text-[15px] font-bold">{t('nav.activity')}</h2>
              <span className="flex-1" />
              <Link to={`/activity/${current.id}`} className="text-sm font-semibold text-ink-muted hover:text-ink">
                {t('dash.seeAll')}
              </Link>
            </div>
            {activity === null ? null : activity.length === 0 ? (
              <p className="px-3 py-3 text-sm text-ink-muted">{t('common.nothingYet')}</p>
            ) : (
              activity.map((a) => (
                <div key={a.id} className="grid gap-0.5 rounded-lg px-3 py-2.5 text-sm hover:bg-canvas">
                  <span className="min-w-0">
                    <span className="font-semibold">{a.actor ?? t('common.someone')}</span> <span className="text-ink-muted">{describe(a)}</span>
                  </span>
                  <span className="text-xs text-ink-muted">{ago(a.at)}</span>
                </div>
              ))
            )}
          </section>
        </aside>
      </div>

      {manage && (
        <div className="sticky bottom-0 z-10 -mx-4 border-t border-line bg-canvas/90 px-4 backdrop-blur-md pt-3 pb-[max(16px,env(safe-area-inset-bottom))] sm:hidden">
          <Button variant="live" className="h-[52px] w-full text-base" onClick={openAdd}>
            <Plus /> {t('dash.add')}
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
  const t = useT();
  return (
    <div className="grid place-items-center gap-3 rounded-2xl border border-dashed border-line-strong bg-surface px-6 py-16 text-center">
      <span className="grid size-12 place-items-center rounded-xl bg-tally text-on-tally [&_svg]:size-5" aria-hidden>
        <Plus />
      </span>
      <h2 className="text-lg font-semibold">{personal ? t('dash.emptyPersonal') : t('dash.emptyTeam')}</h2>
      <p className="max-w-md text-sm text-ink-muted">{manage ? t('dash.emptyManage') : t('dash.emptyMember')}</p>
      {manage && (
        <Button variant="live" size="lg" onClick={onAdd}>
          <Plus /> {t('dash.add')}
        </Button>
      )}
    </div>
  );
}
