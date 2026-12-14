import { LayoutGrid, List, Search, Settings2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { canManage, type Device, versionText } from '@/lib/api';
import { ago, since, who } from '@/lib/format';
import { usePhone } from '@/lib/media';
import { tr, useT } from '@/lib/t';

type Filter = 'all' | 'online' | 'in-use' | 'offline';
type View = 'list' | 'grid';
const VIEW_KEY = 'rdesk.view';

export function status(d: Device) {
  if (!d.online) return { key: 'offline' as const, dot: 'bg-line-strong', word: tr('status.offline'), text: tr('status.offlineSeen', { ago: ago(d.lastSeen) }) };
  if (d.active)
    return { key: 'in-use' as const, dot: 'bg-tally', word: tr('status.inUse'), text: d.viewers[0] ? tr('status.inUseBy', { who: who(d.viewers[0]) }) : tr('status.inUse') };
  if (d.info.signedOut) return { key: 'online' as const, dot: 'bg-online', word: tr('status.online'), text: tr('status.onlineSignedOut') };
  return { key: 'online' as const, dot: 'bg-online', word: tr('status.online'), text: d.onlineSince ? tr('status.onlineFor', { time: since(d.onlineSince) }) : tr('status.online') };
}

const WORD_COLOR = { online: 'text-online', 'in-use': 'text-tally-text', offline: 'text-ink-muted' } as const;
const PILL = { online: 'bg-online/10 text-online', 'in-use': 'bg-tally text-on-tally', offline: 'bg-surface-sunken text-ink-muted' } as const;

function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

/** "Ubuntu 24.04 · 1920×1080" */
function machine(d: Device) {
  return [
    d.info.system?.osName ?? (d.info.desktop || d.info.os),
    d.info.screen ? `${d.info.screen[0]}×${d.info.screen[1]}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The desktops of a workspace: search, filters, and a multiview wall or a list. */
export default function DeviceBrowser({ devices, onSettings }: { devices: Device[]; onSettings: (d: Device) => void }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [tag, setTag] = useState<string | null>(null);
  const [view, setView] = useState<View>(savedView);
  // Phones always get the compact tiles: a list row would crowd the same width.
  const phone = usePhone();

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // storage blocked
    }
  }, [view]);

  const counts = useMemo(() => {
    const c = { all: devices.length, online: 0, 'in-use': 0, offline: 0 };
    for (const d of devices) c[status(d).key]++;
    return c;
  }, [devices]);
  const tags = useMemo(() => [...new Set(devices.flatMap((d) => d.tags))].sort(), [devices]);

  const q = query.trim().toLowerCase();
  const shown = devices.filter((d) => {
    if (filter !== 'all' && status(d).key !== filter) return false;
    if (tag && !d.tags.includes(tag)) return false;
    if (!q) return true;
    const s = d.info.system;
    return [d.name, d.info.hostname, d.info.os, s?.osName, s?.user, ...(s?.ips ?? []), d.agentIp, ...d.tags]
      .filter(Boolean)
      .some((v) => v!.toLowerCase().includes(q));
  });

  const FILTERS: { key: Filter; label: string; dot?: string }[] = [
    { key: 'all', label: t('browse.all') },
    { key: 'online', label: t('status.online'), dot: 'bg-online' },
    { key: 'in-use', label: t('status.inUse'), dot: 'bg-tally' },
    { key: 'offline', label: t('status.offline'), dot: 'bg-line-strong' },
  ];

  const chip = (on: boolean) =>
    `inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold whitespace-nowrap transition-colors sm:h-8 ${
      on ? 'bg-surface text-ink shadow-[0_1px_2px_rgba(11,11,12,0.1)] ring-1 ring-line' : 'text-ink-muted hover:bg-surface-sunken hover:text-ink'
    }`;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 max-sm:contents">
        <div className="flex items-center gap-2 max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:[scrollbar-width:none] sm:contents">
        {FILTERS.map((f) => (
          <button key={f.key} type="button" className={chip(filter === f.key)} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
            {f.dot && <span className={`size-2 rounded-full ${f.dot}`} aria-hidden />}
            {f.label}
            <span className="font-mono text-xs opacity-70">{counts[f.key]}</span>
          </button>
        ))}
        {tags.length > 0 && <span className="mx-1 h-5 w-px bg-line" aria-hidden />}
        {tags.map((x) => (
          <button key={x} type="button" className={chip(tag === x)} aria-pressed={tag === x} onClick={() => setTag(tag === x ? null : x)}>
            #{x}
            {tag === x && <X className="size-3.5" />}
          </button>
        ))}
        </div>
        <span className="flex-1" />
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-10 pl-8 sm:h-9" aria-label={t('browse.search')} placeholder={t('browse.searchPh')} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="flex gap-0.5 rounded-[10px] bg-surface-sunken p-[3px] max-sm:hidden" role="group" aria-label={t('browse.view')}>
          <Button size="sm" variant="ghost" className={`h-[30px] ${view === 'grid' ? 'bg-surface shadow-[0_1px_2px_rgba(11,11,12,0.1)] hover:bg-surface' : 'text-ink-muted'}`} aria-pressed={view === 'grid'} onClick={() => setView('grid')}>
            <LayoutGrid /> {t('browse.multiview')}
          </Button>
          <Button size="sm" variant="ghost" className={`h-[30px] ${view === 'list' ? 'bg-surface shadow-[0_1px_2px_rgba(11,11,12,0.1)] hover:bg-surface' : 'text-ink-muted'}`} aria-pressed={view === 'list'} onClick={() => setView('list')}>
            <List /> {t('browse.list')}
          </Button>
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t('browse.noMatch')}</p>
      ) : view === 'grid' || phone ? (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-3.5 sm:gap-4">
          {shown.map((d) => (
            <li key={d.id} className="min-w-0">
              <Tile d={d} onSettings={onSettings} />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="panel overflow-hidden p-1.5">
          {shown.map((d) => (
            <li key={d.id} className="rounded-xl hover:bg-canvas">
              <ListRow d={d} onSettings={onSettings} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Badges({ d }: { d: Device }) {
  const t = useT();
  return (
    <>
      {d.info.update?.ready ? (
        <Badge variant="secondary" title={t('browse.updateReadyTitle')}>
          {t('browse.updateReady')}
        </Badge>
      ) : (
        d.update?.available && (
          <Badge variant="secondary" title={t('browse.updateAvailTitle', { version: versionText(d.update.latest!) ?? '' })}>
            {t('browse.updateAvail')}
          </Badge>
        )
      )}
      {d.info.access === 'link' && (
        <Badge variant="outline" title={t('browse.linkOnlyTitle')}>
          {t('common.linkOnly')}
        </Badge>
      )}
    </>
  );
}

function ConnectButton({ d }: { d: Device }) {
  const t = useT();
  const linkOnly = d.info.access === 'link';
  return (
    <Button
      size="sm"
      variant={d.online && !linkOnly ? 'live' : 'outline'}
      disabled={!d.online || linkOnly}
      title={linkOnly ? t('common.linkOnlyTitle') : !d.online ? t('status.offline') : d.active ? t('browse.takesOver') : undefined}
      onClick={() => window.open(`/c/${d.id}`, `rdesk-${d.id}`)}
    >
      {t('common.connect')}
    </Button>
  );
}

function Screen({ d }: { d: Device }) {
  const t = useT();
  const st = status(d);
  if (d.online && d.info.signedOut && !d.active) {
    // The last preview is of a desktop that's gone.
    return (
      <span className="relative grid size-full place-items-center rounded-[10px] bg-video text-center">
        <span className="grid gap-0.5 px-6 max-sm:px-2">
          <span className="font-mono text-[13px] text-ink-muted">{t('common.signedOut')}</span>
          <span className="text-xs text-ink-muted max-sm:hidden">{t('browse.newSession')}</span>
        </span>
      </span>
    );
  }
  if (d.online && d.thumbnailAt) {
    return (
      <img
        src={`/api/devices/${d.id}/thumbnail?t=${encodeURIComponent(d.thumbnailAt)}`}
        alt=""
        loading="lazy"
        className="size-full rounded-[10px] bg-video object-contain"
      />
    );
  }
  return (
    <span className={`relative grid size-full place-items-center rounded-[10px] text-center ${d.online ? 'bg-video' : 'bg-surface-sunken'}`}>
      <span className="grid gap-0.5 px-6 max-sm:px-2">
        <span className="font-mono text-[13px] text-ink-muted">{d.online ? t('browse.noPreview') : t('browse.noSignal')}</span>
        <span className="text-xs text-ink-muted max-sm:hidden">
          {d.online ? (canManage(d.role) ? t('browse.turnOnPreviews') : t('browse.previewsOff')) : st.text}
        </span>
      </span>
    </span>
  );
}

function Tile({ d, onSettings }: { d: Device; onSettings: (d: Device) => void }) {
  const t = useT();
  const st = status(d);
  const v = d.viewers[0];
  return (
    <article
      className={`overflow-hidden rounded-2xl border bg-surface transition-[box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_32px_-12px_rgba(11,11,12,0.18)] max-sm:grid max-sm:grid-cols-[132px_minmax(0,1fr)] ${
        d.active ? 'border-tally ring-2 ring-tally' : 'border-line'
      }`}
    >
      <Link to={`/desktops/${d.id}`} className="relative m-2 mb-0 block aspect-[16/10] overflow-hidden rounded-[10px] max-sm:mb-2 max-sm:aspect-auto max-sm:min-h-[88px]" aria-label={t('browse.detailsOf', { name: d.name })}>
        <Screen d={d} />
        {d.active && v && (
          <span className="absolute top-2 left-2 inline-flex h-[22px] max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-tally px-2.5 text-[11.5px] font-semibold text-on-tally">
            <span className="size-1.5 shrink-0 rounded-full bg-on-tally" aria-hidden />
            <span className="truncate">
              {t('browse.live')}<span className="max-sm:hidden"> · {v.email ?? who(v)} · {since(v.since)}</span>
            </span>
          </span>
        )}
        {d.online && d.thumbnailAt && !d.active && !d.info.signedOut && (
          <span className="absolute top-2 left-2 inline-flex h-[22px] items-center rounded-full bg-video/75 px-2.5 font-mono text-[11px] text-[#c9ced8] backdrop-blur">
            {ago(d.thumbnailAt)}
          </span>
        )}
      </Link>
      <div className="grid gap-2.5 px-4 pt-3 pb-3.5 max-sm:content-between max-sm:gap-1 max-sm:px-2.5 max-sm:py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Link to={`/desktops/${d.id}`} className={`min-w-0 truncate text-base font-bold hover:underline hover:decoration-tally hover:decoration-2 hover:underline-offset-4 ${d.online ? '' : 'text-ink-muted'}`}>
            {d.name}
          </Link>
          {d.tags.slice(0, 2).map((x) => (
            <Badge key={x} variant="outline" className="shrink-0 text-muted-foreground max-sm:hidden">
              {x}
            </Badge>
          ))}
          <span className="flex-1" />
          <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold max-sm:hidden ${PILL[st.key]}`}>
            <span className={`size-1.5 rounded-full ${st.dot}`} aria-hidden />
            {st.word}
          </span>
        </div>
        <span className={`truncate font-mono text-[11px] sm:hidden ${WORD_COLOR[st.key]}`}>{st.text}</span>
        <div className="flex min-w-0 items-center gap-2 border-t border-surface-sunken pt-2.5 max-sm:flex-row-reverse max-sm:justify-end max-sm:border-0 max-sm:pt-0">
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-muted max-sm:hidden">{machine(d) || st.text}</span>
          <Button variant="ghost" size="icon-sm" aria-label={t(canManage(d.role) ? 'browse.settingsFor' : 'browse.detailsFor', { name: d.name })} title={t(canManage(d.role) ? 'common.settings' : 'common.details')} onClick={() => onSettings(d)}>
            <Settings2 />
          </Button>
          <ConnectButton d={d} />
        </div>
        {(d.update?.available || d.info.update?.ready || d.info.access === 'link') && (
          <div className="flex flex-wrap gap-1 max-sm:hidden">
            <Badges d={d} />
          </div>
        )}
      </div>
    </article>
  );
}

function ListRow({ d, onSettings }: { d: Device; onSettings: (d: Device) => void }) {
  const t = useT();
  const st = status(d);
  const meta = [
    d.info.hostname && d.info.hostname !== d.name ? d.info.hostname : null,
    machine(d),
    d.info.system?.ips?.[0],
    versionText(d.info),
  ].filter(Boolean);
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 ${d.active ? 'shadow-[inset_4px_0_0_var(--tally)]' : ''}`}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className={`size-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
          <Link to={`/desktops/${d.id}`} className="max-w-[calc(100%-1.25rem)] truncate font-semibold hover:underline">
            {d.name}
          </Link>
          <span className={`text-[13px] font-medium ${WORD_COLOR[st.key]}`}>{st.text}</span>
          <Badges d={d} />
          {d.tags.map((x) => (
            <Badge key={x} variant="outline" className="text-muted-foreground">
              {x}
            </Badge>
          ))}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5 pl-5 font-mono text-xs text-muted-foreground">
          {meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2 pl-5 sm:pl-0">
        <Button variant="ghost" size="sm" onClick={() => onSettings(d)}>
          <Settings2 /> {t(canManage(d.role) ? 'common.settings' : 'common.details')}
        </Button>
        <ConnectButton d={d} />
      </div>
    </div>
  );
}
