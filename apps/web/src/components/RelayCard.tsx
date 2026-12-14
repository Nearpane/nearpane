// Which TURN relay this account's sessions use when they go through one:
// the nearest (the browser measures them), or one picked by name. Hidden
// when the service has fewer than two relays.

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { tr, useT } from '@/lib/t';

interface Relays {
  choice: string | null;
  relays: { id: string; name: string }[];
}

const NEAREST = 'nearest';

export default function RelayCard() {
  const t = useT();
  const [r, setR] = useState<Relays | null>(null);

  useEffect(() => {
    api<Relays>('GET', '/api/me/relay')
      .then(setR)
      .catch(() => {});
  }, []);

  if (!r || r.relays.length < 2) return null;

  const choose = async (v: string) => {
    try {
      setR(await api<Relays>('POST', '/api/me/relay', { choice: v === NEAREST ? null : v }));
      toast.success(tr('relay.saved'));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr('relay.saveFailed'));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('relay.title')}</CardTitle>
        <CardDescription>{t('relay.desc')}</CardDescription>
      </CardHeader>
      <CardContent>
        <Select value={r.choice ?? NEAREST} onValueChange={(v) => void choose(v)}>
          <SelectTrigger className="w-full sm:w-72" aria-label={t('relay.title')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NEAREST}>{t('relay.nearest')}</SelectItem>
            {r.relays.map((x) => (
              <SelectItem key={x.id} value={x.id}>
                {x.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardContent>
    </Card>
  );
}
