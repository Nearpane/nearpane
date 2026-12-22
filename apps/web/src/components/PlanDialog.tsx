// Picking a workspace's plan while that costs nothing (PLANS_FREE_UNTIL on
// the server). There is no payment yet.

import { Check } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api, type PlanId, type Usage } from '@/lib/api';
import { bytes } from '@/lib/format';
import { LANG_TAG, useCurrentLang } from '@/lib/i18n';
import { offerDay } from '@/lib/offer';
import { useT } from '@/lib/t';

export default function PlanDialog({
  workspaceId,
  usage: u,
  personal,
  suggested,
  open,
  onOpenChange,
  onChanged,
}: {
  workspaceId: string;
  usage: Usage;
  personal: boolean;
  /** The plan they came for (from the pricing page). */
  suggested: PlanId | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: (u: Usage) => void;
}) {
  const t = useT();
  const tag = LANG_TAG[useCurrentLang()];
  const [busy, setBusy] = useState<PlanId | null>(null);
  if (!u.offer) return null;
  const { until, plans } = u.offer;
  const main = suggested && suggested !== u.plan ? suggested : u.plan === 'free' ? 'pro' : null;

  async function pick(id: PlanId, name: string) {
    setBusy(id);
    try {
      onChanged((await api<{ usage: Usage }>('PUT', `/api/workspaces/${workspaceId}/plan`, { plan: id })).usage);
      toast.success(t('plan.changed', { name }));
      onOpenChange(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t('plan.choose')}</DialogTitle>
          <DialogDescription>{t('plan.offer', { date: offerDay(tag, until) })}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-3">
          {plans.map((p) => {
            const l = p.limits;
            const items = [
              t('plan.nDesktops', { n: l.devices ?? '∞' }),
              !personal && t('plan.nPeople', { n: l.members ?? '∞' }),
              t('plan.nShares', { n: l.sharesPerDevice ?? '∞' }),
              l.relay ? t('plan.nRelay', { size: bytes(l.relayBytesPerMonth ?? 0) }) : t('plan.noRelay'),
            ].filter((x): x is string => !!x);
            const current = p.id === u.plan;
            return (
              <section key={p.id} aria-label={p.name} className={`flex flex-col gap-3 rounded-xl border p-4 ${p.id === main ? 'border-2 border-primary' : ''}`}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold">{p.name}</h3>
                  {current && <Badge variant="outline">{t('plan.current')}</Badge>}
                </div>
                <p className="text-sm">
                  {p.price > 0 ? (
                    <>
                      <span className="text-2xl font-bold">$0</span> <s className="text-muted-foreground">{t('plan.perMonth', { price: `$${p.price}` })}</s>
                    </>
                  ) : (
                    <span className="text-2xl font-bold">$0</span>
                  )}
                </p>
                <ul className="grid gap-1.5 text-sm">
                  {items.map((i) => (
                    <li key={i} className="flex gap-2">
                      <Check className="mt-0.5 size-4 shrink-0" aria-hidden /> {i}
                    </li>
                  ))}
                </ul>
                <Button className="mt-auto" variant={p.id === main ? 'default' : 'outline'} disabled={current || !!busy} onClick={() => void pick(p.id, p.name)}>
                  {current ? t('plan.current') : t('plan.switch', { name: p.name })}
                </Button>
              </section>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">{t(personal ? 'plan.scopePersonal' : 'plan.scopeTeam')}</p>
      </DialogContent>
    </Dialog>
  );
}
