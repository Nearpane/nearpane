// The regions this service has TURN relays in now, with how far they are from
// this browser, and which one this account's sessions use when they go
// through a relay: the nearest (measured on connect), or one picked here. A
// region may have several relays: sessions there use the nearest that
// answers. Hidden with no relay; with a single region there's no choice.

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, type RelayChoices as Relays } from '@/lib/api';
import { tr, useT } from '@/lib/t';
import { regionRtt } from '@/remote/relay';

type Relay = Relays['relays'][number];

function Row({ name, detail, latency, radio }: { name: string; detail?: string | null; latency?: string; radio?: { checked: boolean; onPick: () => void } }) {
  return (
    <li>
      <label className={`flex items-center gap-3 py-2.5 text-sm ${radio ? 'cursor-pointer' : ''}`}>
        {radio && <input type="radio" name="relay" className="size-4 shrink-0 accent-primary" checked={radio.checked} onChange={radio.onPick} />}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{name}</span>
          {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
        </span>
        {latency && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{latency}</span>}
      </label>
    </li>
  );
}

export default function RelayCard() {
  const t = useT();
  const [r, setR] = useState<Relays | null>(null);
  /** Round trips by relay id, in ms; null: no answer; missing: still measuring. */
  const [rtt, setRtt] = useState<Record<string, number | null>>({});

  useEffect(() => {
    let gone = false;
    api<Relays>('GET', '/api/me/relay')
      .then((got) => {
        if (gone) return;
        setR(got);
        for (const { id, stun } of got.relays) {
          if (stun.length) void regionRtt(stun).then((ms) => !gone && setRtt((m) => ({ ...m, [id]: ms })));
        }
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);

  if (!r || !r.relays.length) return null;

  const choose = async (choice: string | null) => {
    try {
      setR(await api<Relays>('POST', '/api/me/relay', { choice }));
      toast.success(tr('relay.saved'));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr('relay.saveFailed'));
    }
  };

  const latency = ({ id, stun }: Relay) => {
    const ms = stun.length ? rtt[id] : null;
    if (ms === undefined) return t('relay.measuring');
    return ms === null ? t('relay.noLatency') : t('relay.latency', { ms });
  };
  const radio = (id: string | null) => (r.relays.length > 1 ? { checked: r.choice === id, onPick: () => void choose(id) } : undefined);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('relay.title')}</CardTitle>
        <CardDescription>{t('relay.desc')}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y" aria-label={t('relay.title')}>
          {r.relays.length > 1 && <Row name={t('relay.nearest')} detail={t('relay.auto')} radio={radio(null)} />}
          {r.relays.map((x) => (
            <Row
              key={x.id}
              name={x.name}
              detail={[x.region, x.nodes > 1 ? t('relay.nodes', { n: x.nodes }) : null].filter(Boolean).join(' · ') || null}
              latency={latency(x)}
              radio={radio(x.id)}
            />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
