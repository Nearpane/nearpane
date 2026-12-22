// The connection choices in the viewer's menus: how good the link is, the
// route and the relay server, the remote screen size and remote sound.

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
  const rtt = (id: string) => (typeof relayRtt[id] === 'number' ? ` · ${relayRtt[id]} ms` : '');
  return (
    <>
      <DropdownMenuLabel className="flex items-center gap-2 font-normal">
        <QualityDot quality={quality} />
        {quality?.text ?? 'Measuring…'}
      </DropdownMenuLabel>
      {quality?.level === 'poor' && (
        <DropdownMenuLabel className="text-muted-foreground pt-0 text-xs font-normal">
          {quality.lossPct >= 8 && features.relay && prefs.route === 'auto'
            ? 'Try the relay route or a smaller screen.'
            : 'A smaller screen needs less data.'}
        </DropdownMenuLabel>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Route</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={prefs.route} onValueChange={(v) => onRoute(v as Prefs['route'])}>
        <DropdownMenuRadioItem value="auto">
          {features.autoRelay ? 'Automatic (now via the relay: fewer losses)' : 'Automatic (direct if possible)'}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="relay" disabled={!features.relay}>
          Through the relay{features.relay ? '' : ' (none set up)'}
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      {features.relay && relays && relays.relays.length > 1 && (
        <>
          <DropdownMenuLabel>Relay server</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={relays.choice ?? NEAREST} onValueChange={(v) => onRelay(v === NEAREST ? null : v)}>
            <DropdownMenuRadioItem value={NEAREST}>Nearest (automatic)</DropdownMenuRadioItem>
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
          <DropdownMenuLabel>When bandwidth is short</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={prefs.picture} onValueChange={(v) => onPicture(v as Prefs['picture'])}>
            <DropdownMenuRadioItem value="balanced">Balanced</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="sharp">Sharper picture (fewer frames)</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="smooth">Less delay (softer picture)</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuLabel>Frame rate</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={String(prefs.fps ?? 'auto')} onValueChange={(v) => onFps(v === 'auto' ? null : (Number(v) as Prefs['fps']))}>
            <DropdownMenuRadioItem value="auto">Automatic</DropdownMenuRadioItem>
            {FPS_CHOICES.map((f) => (
              <DropdownMenuRadioItem key={f} value={String(f)}>
                {f} fps{f > 60 ? ' (local network)' : ''}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Remote screen size</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={String(prefs.scale)} onValueChange={(v) => onScale(Number(v) as Prefs['scale'])}>
        <DropdownMenuRadioItem value="1">Match this window</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="0.75">75% (less data)</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="0.5">50% (slow networks)</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem checked={prefs.sound && features.sound} disabled={!features.sound} onCheckedChange={(v) => onSound(v === true)}>
        Remote sound{features.sound ? '' : ' (not available)'}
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
