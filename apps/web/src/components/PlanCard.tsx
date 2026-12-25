// A workspace's plan: its limits, what's used, and the relay fallback.

import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import PlanDialog from '@/components/PlanDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { api, type PlanId, type Usage } from '@/lib/api';
import { bytes } from '@/lib/format';
import { LANG_TAG, useCurrentLang } from '@/lib/i18n';
import { offerDay } from '@/lib/offer';
import { useT } from '@/lib/t';

function Meter({ label, used, limit, text }: { label: string; used: number; limit: number | null; text?: string }) {
  const t = useT();
  if (limit === null) {
    return (
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground">{text ?? used}</span>
      </div>
    );
  }
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 100;
  const full = used >= limit;
  return (
    <div className="grid gap-1">
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className={full ? 'font-medium text-destructive' : 'text-muted-foreground'}>{text ?? t('plan.of', { used, limit })}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-label={label} aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit}>
        <div className={`h-full rounded-full ${full ? 'bg-destructive' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function PlanCard({
  workspaceId,
  manage,
  owner,
  personal,
  suggested = null,
  onSuggestedDone,
}: {
  workspaceId: string;
  /** Admins and owners: the relay switch. */
  manage: boolean;
  /** Owners: picking the plan. */
  owner: boolean;
  personal: boolean;
  /** Open the plans at once, with this one in front. */
  suggested?: PlanId | null;
  onSuggestedDone?: () => void;
}) {
  const t = useT();
  const tag = LANG_TAG[useCurrentLang()];
  const [picking, setPicking] = useState(!!suggested);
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

  function openPlans(open: boolean) {
    setPicking(open);
    if (!open && suggested) onSuggestedDone?.();
  }

  if (!u) return null;
  const { limits, usage } = u;

  async function setRelay(on: boolean) {
    try {
      setU((await api<{ usage: Usage }>('PUT', `/api/workspaces/${workspaceId}/relay`, { on })).usage);
      toast.success(t(on ? 'plan.relayOn' : 'plan.relayOff'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  let relay: ReactNode;
  if (u.relayPolicy === 'off') {
    relay = <p className="text-sm text-muted-foreground">{t('plan.directOnly')}</p>;
  } else if (u.relayPolicy === 'all') {
    relay = <p className="text-sm text-muted-foreground">{t('plan.relayAll')}</p>;
  } else if (!limits.relay) {
    relay = <p className="text-sm text-muted-foreground">{t('plan.paidRelay')}</p>;
  } else {
    relay = (
      <div className="grid gap-3">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">{t('plan.relay')}</p>
            <p className="text-xs text-muted-foreground">{t('plan.relayDesc')}</p>
          </div>
          <Switch checked={u.relayOn} disabled={!manage} onCheckedChange={(on) => void setRelay(on)} aria-label={t('plan.relay')} />
        </div>
        <Meter
          label={t('plan.relayTraffic')}
          used={usage.relayBytes}
          limit={limits.relayBytesPerMonth}
          text={limits.relayBytesPerMonth === null ? bytes(usage.relayBytes) : t('plan.of', { used: bytes(usage.relayBytes), limit: bytes(limits.relayBytesPerMonth) })}
        />
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          {u.planLimits ? (
            <>
              {t('plan.title')} <Badge variant="outline">{u.planName}</Badge>
            </>
          ) : (
            t('plan.usage')
          )}
        </CardTitle>
        <CardDescription>
          {limits.sharesPerDevice === null ? t('plan.unlimited') : t('plan.shares', { n: limits.sharesPerDevice })}
          {u.planLimits && u.plan === 'free' && !u.offer && t('plan.free')}
          {u.offer && t(u.planOffer ? 'plan.freeUntil' : 'plan.offerShort', { date: offerDay(tag, u.offer.until) })}
        </CardDescription>
        {owner && u.offer && (
          <CardAction>
            <Button size="sm" variant={u.plan === 'free' ? 'default' : 'outline'} onClick={() => setPicking(true)}>
              {t(u.plan === 'free' ? 'plan.upgrade' : 'plan.change')}
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="grid gap-4">
        <Meter label={t('plan.desktops')} used={usage.devices} limit={limits.devices} />
        {!personal && <Meter label={t('plan.people')} used={usage.members} limit={limits.members} />}
        {relay}
      </CardContent>
      {owner && <PlanDialog workspaceId={workspaceId} usage={u} personal={personal} suggested={suggested} open={picking} onOpenChange={openPlans} onChanged={setU} />}
    </Card>
  );
}
