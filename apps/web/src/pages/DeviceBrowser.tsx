import { LayoutGrid, List, Monitor, Search, Settings2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { canManage, type Device, versionText } from '@/lib/api';
import { ago, since } from '@/lib/format';

type Filter = 'all' | 'online' | 'in-use' | 'offline';
type View = 'list' | 'grid';
const VIEW_KEY = 'rdesk.view';

function status(d: Device) {
  if (!d.online) return { key: 'offline' as const, dot: 'bg-muted-foreground/50', text: `Offline · seen ${ago(d.lastSeen)}` };
  if (d.active) return { key: 'in-use' as const, dot: 'bg-tally', text: d.viewers[0]?.email ? `In use by ${d.viewers[0].email}` : 'In use' };
  return { key: 'online' as const, dot: 'bg-online', text: d.onlineSince ? `Online for ${since(d.onlineSince)}` : 'Online' };
}

function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list';
  } catch {
    return 'list';
  }
}

/** The desktops of a workspace: summary, search, filters, list or grid. */
export default function DeviceBrowser({ devices, onSettings }: { devices: Device[]; onSettings: (d: Device) => void }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [tag, setTag] = useState<string | null>(null);
  const [view, setView] = useState<View>(savedView);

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
    { key: 'all', label: 'All' },
    { key: 'online', label: 'Online', dot: 'bg-online' },
    { key: 'in-use', label: 'In use', dot: 'bg-tally' },
    { key: 'offline', label: 'Offline', dot: 'bg-muted-foreground/50' },
  ];

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search name, host, address, tag…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="flex rounded-md border p-0.5" role="group" aria-label="Status">
          {FILTERS.map((f) => (
            <Button
              key={f.key}
              size="sm"
              variant={filter === f.key ? 'secondary' : 'ghost'}
              className="h-7 gap-1.5 px-2.5"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
            >
              {f.dot && <span className={`size-2 rounded-full ${f.dot}`} aria-hidden />}
              {f.label}
              <span className="text-xs text-muted-foreground">{counts[f.key]}</span>
            </Button>
          ))}
        </div>
        <div className="flex rounded-md border p-0.5" role="group" aria-label="View">
          <Button size="icon" variant={view === 'list' ? 'secondary' : 'ghost'} className="size-7" title="List" aria-pressed={view === 'list'} onClick={() => setView('list')}>
            <List />
          </Button>
          <Button size="icon" variant={view === 'grid' ? 'secondary' : 'ghost'} className="size-7" title="Grid with previews" aria-pressed={view === 'grid'} onClick={() => setView('grid')}>
            <LayoutGrid />
          </Button>
        </div>
      </div>
      {tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {tags.map((t) => (
            <button key={t} type="button" onClick={() => setTag(tag === t ? null : t)}>
              <Badge variant={tag === t ? 'default' : 'outline'} className="cursor-pointer">
                {t}
                {tag === t && <X />}
              </Badge>
            </button>
          ))}
        </div>
      )}

      {shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No desktops match.</p>
      ) : view === 'list' ? (
        <ul className="grid gap-2.5">
          {shown.map((d) => (
            <li key={d.id}>
              <ListRow d={d} onSettings={onSettings} />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((d) => (
            <li key={d.id}>
              <GridCard d={d} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Badges({ d }: { d: Device }) {
  return (
    <>
      {d.info.update?.ready ? (
        <Badge variant="secondary" title="Downloaded; it switches once nobody is connected">
          Update ready
        </Badge>
      ) : (
        d.update?.available && (
          <Badge variant="secondary" title={`${versionText(d.update.latest!)} is available (Settings: Update now)`}>
            Update available
          </Badge>
        )
      )}
      {d.info.access === 'link' && (
        <Badge variant="outline" title="Set to link only on that machine: only its connect link works">
          Link only
        </Badge>
      )}
    </>
  );
}

function ConnectButton({ d }: { d: Device }) {
  const linkOnly = d.info.access === 'link';
  return (
    <Button
      size="sm"
      variant="live"
      disabled={!d.online || linkOnly}
      title={linkOnly ? 'Link only: open it with its connect link' : d.online ? undefined : 'Offline'}
      onClick={() => window.open(`/c/${d.id}`, `rdesk-${d.id}`)}
    >
      Connect
    </Button>
  );
}

function ListRow({ d, onSettings }: { d: Device; onSettings: (d: Device) => void }) {
  const st = status(d);
  const meta = [
    st.text,
    d.info.hostname && d.info.hostname !== d.name ? d.info.hostname : null,
    d.info.system?.osName ?? (d.info.desktop || d.info.os),
    d.info.system?.ips?.[0],
    versionText(d.info),
  ].filter(Boolean);
  return (
    <Card className="py-3.5">
      <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className={`size-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
            <Link to={`/desktops/${d.id}`} className="max-w-[calc(100%-1.25rem)] truncate font-medium hover:underline">
              {d.name}
            </Link>
            <Badges d={d} />
            {d.tags.map((t) => (
              <Badge key={t} variant="outline" className="text-muted-foreground">
                {t}
              </Badge>
            ))}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5 pl-5 text-xs text-muted-foreground">
            {meta.map((m) => (
              <span key={m}>{m}</span>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 pl-5 sm:pl-0">
          <Button variant="ghost" size="sm" onClick={() => onSettings(d)}>
            <Settings2 /> {canManage(d.role) ? 'Settings' : 'Details'}
          </Button>
          <ConnectButton d={d} />
        </div>
      </CardContent>
    </Card>
  );
}

function GridCard({ d }: { d: Device }) {
  const st = status(d);
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <Link to={`/desktops/${d.id}`} className="block aspect-video bg-muted" aria-label={`${d.name} details`}>
        {d.thumbnailAt ? (
          <img
            src={`/api/devices/${d.id}/thumbnail?t=${encodeURIComponent(d.thumbnailAt)}`}
            alt=""
            loading="lazy"
            className={`size-full bg-black object-contain ${d.online ? '' : 'opacity-50 grayscale'}`}
          />
        ) : (
          <span className="grid size-full place-items-center text-center text-xs text-muted-foreground">
            <span>
              <Monitor className="mx-auto mb-1 size-6" />
              {canManage(d.role) ? 'Turn on previews in Settings' : 'No preview'}
            </span>
          </span>
        )}
      </Link>
      <CardContent className="grid gap-1.5 p-3">
        <div className="flex items-center gap-2">
          <span className={`size-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
          <Link to={`/desktops/${d.id}`} className="min-w-0 flex-1 truncate font-medium hover:underline">
            {d.name}
          </Link>
          <ConnectButton d={d} />
        </div>
        <p className="truncate text-xs text-muted-foreground">{st.text}</p>
        <div className="flex flex-wrap gap-1">
          <Badges d={d} />
          {d.tags.map((t) => (
            <Badge key={t} variant="outline" className="text-muted-foreground">
              {t}
            </Badge>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
