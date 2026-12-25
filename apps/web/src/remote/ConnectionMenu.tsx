// The connection choices in the viewer's menus: how good the link is, the
// route and the relay region, the remote screen size and remote sound.

import type { ReactNode } from 'react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { RelayChoices } from '@/lib/api';
import { FPS_CHOICES, type Prefs } from './prefs';
import type { Quality } from './quality';
import type { Features } from './session';
import { useT } from './text';

export interface ConnectionProps {
  quality: Quality | null;
  prefs: Prefs;
  features: Features;
  onRoute(route: Prefs['route']): void;
  onScale(scale: Prefs['scale']): void;
  onSound(sound: boolean): void;
  onPicture(picture: Prefs['picture']): void;
  onFps(fps: Prefs['fps']): void;
  /** The relays this account can pick from (null: not signed in, or not loaded). */
  relays: RelayChoices | null;
  /** Round trips to them from here, in ms, by id (null: no answer). */
  relayRtt: Record<string, number | null>;
  onRelay(choice: string | null): void;
}

const NEAREST = 'nearest';

export function QualityDot({ quality }: { quality: Quality | null }) {
  return <span className={`quality-dot ${quality?.level ?? 'unknown'}`} aria-hidden />;
}

/** The menu's items, for the floating toolbar and the phone's "More" menu. */
export function ConnectionItems({ quality, prefs, features, onRoute, onScale, onSound, onPicture, onFps, relays, relayRtt, onRelay }: ConnectionProps) {
  const t = useT();
  const rtt = (id: string) => (typeof relayRtt[id] === 'number' ? ` · ${t('ms', { ms: relayRtt[id]! })}` : '');
  return (
    <>
      <DropdownMenuLabel className="flex items-center gap-2 font-normal">
        <QualityDot quality={quality} />
        {quality?.text ?? t('measuring')}
      </DropdownMenuLabel>
      {quality?.level === 'poor' && (
        <DropdownMenuLabel className="text-muted-foreground pt-0 text-xs font-normal">
          {quality.lossPct >= 8 && features.relay && prefs.route !== 'relay'
            ? t('tryRelay')
            : t('trySmaller')}
        </DropdownMenuLabel>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t('route')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={prefs.route} onValueChange={(v) => onRoute(v as Prefs['route'])}>
        <DropdownMenuRadioItem value="auto">
          {features.autoRelay ? t('routeAutoRelay') : t('routeAuto')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="direct">{t('routeDirect')}</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="relay" disabled={!features.relay}>
          {features.relay ? t('routeRelay') : t('routeRelayNone')}
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      {features.relay && relays && relays.relays.length > 1 && (
        <>
          <DropdownMenuLabel>{t('relayRegion')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={relays.choice ?? NEAREST} onValueChange={(v) => onRelay(v === NEAREST ? null : v)}>
            <DropdownMenuRadioItem value={NEAREST}>{t('nearest')}</DropdownMenuRadioItem>
            {relays.relays.map((r) => (
              <DropdownMenuRadioItem key={r.id} value={r.id}>
                {r.name}
                {rtt(r.id)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </>
      )}
      {features.view && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('bandwidth')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={prefs.picture} onValueChange={(v) => onPicture(v as Prefs['picture'])}>
            <DropdownMenuRadioItem value="balanced">{t('balanced')}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="sharp">{t('sharp')}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="smooth">{t('smooth')}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuLabel>{t('frameRate')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={String(prefs.fps ?? 'auto')} onValueChange={(v) => onFps(v === 'auto' ? null : (Number(v) as Prefs['fps']))}>
            <DropdownMenuRadioItem value="auto">{t('automatic')}</DropdownMenuRadioItem>
            {FPS_CHOICES.map((f) => (
              <DropdownMenuRadioItem key={f} value={String(f)}>
                {t(f > 60 ? 'fpsLan' : 'fps', { fps: f })}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t('screenSize')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={String(prefs.scale)} onValueChange={(v) => onScale(Number(v) as Prefs['scale'])}>
        <DropdownMenuRadioItem value="1">{t('matchWindow')}</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="0.75">{t('scale75')}</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="0.5">{t('scale50')}</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem checked={prefs.sound && features.sound} disabled={!features.sound} onCheckedChange={(v) => onSound(v === true)}>
        {features.sound ? t('sound') : t('soundNone')}
      </DropdownMenuCheckboxItem>
    </>
  );
}

export function ConnectionMenu({ children, ...props }: ConnectionProps & { children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="dark max-h-[85vh] w-64 overflow-y-auto">
        <ConnectionItems {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
