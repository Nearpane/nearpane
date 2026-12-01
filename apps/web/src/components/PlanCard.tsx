// A workspace's plan: its limits, what's used, and the relay fallback.

import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { api, type Usage } from '@/lib/api';
import { bytes } from '@/lib/format';

function Meter({ label, used, limit, text }: { label: string; used: number; limit: number; text?: string }) {
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 100;
  const full = used >= limit;
  return (
    <div className="grid gap-1">
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className={full ? 'font-medium text-destructive' : 'text-muted-foreground'}>{text ?? `${used} of ${limit}`}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-label={label} aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit}>
        <div className={`h-full rounded-full ${full ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function PlanCard({ workspaceId, manage, personal }: { workspaceId: string; manage: boolean; personal: boolean }) {
  const [u, setU] = useState<Usage | null>(null);

  const load = useCallback(async () => {
    try {
      setU((await api<{ usage: Usage }>('GET', `/api/workspaces/${workspaceId}/usage`)).usage);
    } catch {
      setU(null);
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!u) return null;
  const { limits, usage } = u;

  async function setRelay(on: boolean) {
    try {
      setU((await api<{ usage: Usage }>('PUT', `/api/workspaces/${workspaceId}/relay`, { on })).usage);
      toast.success(on ? 'Relay fallback on' : 'Relay fallback off');
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  let relay: ReactNode;
  if (u.relayPolicy === 'off') {
    relay = <p className="text-sm text-muted-foreground">This server offers direct connections only.</p>;
  } else if (u.relayPolicy === 'all') {
    relay = <p className="text-sm text-muted-foreground">Every session on this server may fall back to the relay when a direct connection fails.</p>;
  } else if (!limits.relay) {
    relay = (
      <p className="text-sm text-muted-foreground">
        Direct connections only. Paid plans add a relay fallback for networks where a direct connection can't be made.
      </p>
    );
  } else {
    relay = (
      <div className="grid gap-3">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Relay fallback</p>
            <p className="text-xs text-muted-foreground">When a direct connection fails, route the session through our relay. Slower, but it connects.</p>
          </div>
          <Switch checked={u.relayOn} disabled={!manage} onCheckedChange={(on) => void setRelay(on)} aria-label="Relay fallback" />
        </div>
        <Meter
          label="Relay traffic this month"
          used={usage.relayBytes}
          limit={limits.relayBytesPerMonth}
          text={`${bytes(usage.relayBytes)} of ${bytes(limits.relayBytesPerMonth)}`}
        />
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          Plan <Badge variant="outline">{u.planName}</Badge>
        </CardTitle>
        <CardDescription>
          Up to {limits.sharesPerDevice} live share links per desktop.
          {u.plan === 'free' && ' Free while we grow.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <Meter label="Desktops" used={usage.devices} limit={limits.devices} />
        {!personal && <Meter label="People (with pending invites)" used={usage.members} limit={limits.members} />}
        {relay}
      </CardContent>
    </Card>
  );
}
