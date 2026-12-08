// Which TURN relay this account's sessions use when they go through one:
// the nearest (the browser measures them), or one picked by name. Hidden
// when the service has fewer than two relays.

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';

interface Relays {
  choice: string | null;
  relays: { id: string; name: string }[];
}

const NEAREST = 'nearest';

export default function RelayCard() {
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
      toast.success('Saved. It applies from your next connection.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save');
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Relay</CardTitle>
        <CardDescription>
          Used when a desktop can’t be reached directly, or when you choose the relay route. Nearest is measured by your browser each time you connect.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Select value={r.choice ?? NEAREST} onValueChange={(v) => void choose(v)}>
          <SelectTrigger className="w-full sm:w-72" aria-label="Relay">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NEAREST}>Nearest (automatic)</SelectItem>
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
