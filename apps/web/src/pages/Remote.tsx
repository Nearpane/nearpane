import { BarChart3, ChevronLeft, Ellipsis, Expand, GripVertical, Hand, Keyboard, Maximize, MousePointerClick, Power, Upload, Users } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { parseConnectLocation } from '@rdesk/protocol';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { api, type RelayChoices } from '@/lib/api';
import { getLang } from '@/lib/i18n';
import { useMedia } from '@/lib/media';
import { helpPage } from '@/lib/pages';
import { ConnectionItems, ConnectionMenu, QualityDot } from '@/remote/ConnectionMenu';
import { plainFiles } from '@/remote/files';
import { personColor } from '@/remote/pointers';
import { loadPrefs, type Prefs } from '@/remote/prefs';
import type { Quality } from '@/remote/quality';
import { regionRtt } from '@/remote/relay';
import { RemoteController, type Features, type Room, type Status } from '@/remote/session';
import { attachSoftKeyboard, tap } from '@/remote/softkeys';
import { makeDraggable } from '@/remote/toolbar';
import '@/remote/remote.css';

const keySlot = (id: string) => `rdesk.key.${id}`;

/** Who is watching, and what this browser can do about control. */
function PeopleItems({ room, onTake, onRelease }: { room: Room; onTake: () => void; onRelease: () => void }) {
  const mine = room.holder === room.me;
  return (
    <>
      <DropdownMenuLabel>Watching ({room.people.length})</DropdownMenuLabel>
      {room.people.map((p, i) => (
        <div key={i} className="flex items-center gap-2 px-2 py-1 text-sm">
          {/* The colour of their pointer on the others' screens. */}
          <span className="size-2.5 shrink-0 rounded-full" style={{ background: personColor(room.colors[i]) }} aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {p}
            {i === room.me && <span className="text-muted-foreground"> (you)</span>}
          </span>
          {i === room.holder && <span className="text-xs text-primary">in control</span>}
        </div>
      ))}
      <DropdownMenuSeparator />
      {mine ? (
        <DropdownMenuItem onSelect={onRelease}>
          <Hand /> Let others take control
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem onSelect={onTake}>
          <Hand /> Take control
        </DropdownMenuItem>
      )}
    </>
  );
}

/** For a browser that watches while someone else controls the desktop. */
function controlNotice(room: Room | null, busy: string | null): string | null {
  if (!room || room.people.length < 2 || room.holder === room.me) return null;
  if (busy) return `${busy} is still using it. Wait until they pause, then click or type.`;
  if (room.holder === null) return 'Nobody is in control. Click or type to take over.';
  return `${room.people[room.holder]} is in control. Click or type once they pause to take over.`;
}

/** The keys row above the phone keyboard: modifiers (sticky), then keys phones lack. */
const MOD_KEYS = [
  { code: 'ControlLeft', label: 'Ctrl' },
  { code: 'AltLeft', label: 'Alt' },
  { code: 'ShiftLeft', label: 'Shift' },
  { code: 'MetaLeft', label: 'Super' },
];
const SPECIAL_KEYS: { code: string; label: string; title?: string }[] = [
  { code: 'Escape', label: 'Esc' },
  { code: 'Tab', label: 'Tab' },
  { code: 'ArrowLeft', label: '←', title: 'Left' },
  { code: 'ArrowUp', label: '↑', title: 'Up' },
  { code: 'ArrowDown', label: '↓', title: 'Down' },
  { code: 'ArrowRight', label: '→', title: 'Right' },
  { code: 'Delete', label: 'Del' },
  { code: 'Home', label: 'Home' },
  { code: 'End', label: 'End' },
  { code: 'PageUp', label: 'PgUp' },
  { code: 'PageDown', label: 'PgDn' },
  ...Array.from({ length: 12 }, (_, i) => ({ code: `F${i + 1}`, label: `F${i + 1}` })),
];

/**
 * The device key from the link's #k=, remembered for this tab only
 * (sessionStorage dies with the tab) so a refresh reconnects after we strip
 * it from the address bar. null: no key; the server's pass is used instead.
 */
function resolveKey(deviceId: string): string | null {
  const fresh = parseConnectLocation(location);
  try {
    if (fresh?.deviceId === deviceId) {
      sessionStorage.setItem(keySlot(deviceId), fresh.key);
      return fresh.key;
    }
    return sessionStorage.getItem(keySlot(deviceId));
  } catch {
    return fresh?.deviceId === deviceId ? fresh.key : null;
  }
}

/** /c/<device>[#k=key]: from the dashboard (a pass) or a connect link (the key). */
export default function Remote() {
  const { deviceId = '' } = useParams();
  return <RemoteScreen deviceId={deviceId} />;
}

/** The remote screen. `shareToken`: opened from a share link (/s/<token>). */
export function RemoteScreen({ deviceId, shareToken = null }: { deviceId: string; shareToken?: string | null }) {
  const validId = /^[A-Za-z0-9_-]{8,64}$/.test(deviceId);
  const key = useMemo(() => (validId && !shareToken ? resolveKey(deviceId) : null), [deviceId, validId, shareToken]);
  const secure = window.isSecureContext && !!crypto.subtle;

  const videoRef = useRef<HTMLVideoElement>(null);
  const cursorRef = useRef<HTMLImageElement>(null);
  const pointersRef = useRef<HTMLDivElement>(null);
  const transfersRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const gripRef = useRef<HTMLSpanElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ctlRef = useRef<RemoteController | null>(null);
  const statsOn = useRef(false);

  const [status, setStatus] = useState<Status | null>({ text: 'Starting…' });
  const [toolbar, setToolbar] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [statsText, setStatsText] = useState('');
  const [dropping, setDropping] = useState(false);
  // Phones and tablets: a control bar along the bottom instead of the floating toolbar.
  const touch = useMedia('(pointer: coarse)');
  const keysRef = useRef<HTMLTextAreaElement>(null);
  const [keys, setKeys] = useState(false);
  // Modifiers armed on the keys row; they apply to the next key, then clear.
  const [mods, setMods] = useState<string[]>([]);
  const modsRef = useRef<string[]>([]);
  const armMods = (m: string[]) => {
    modsRef.current = m;
    setMods(m);
  };
  const takeMods = () => {
    const m = modsRef.current;
    if (m.length) armMods([]);
    return m;
  };
  const pressKey = (code: string) => {
    const send = (msg: object) => ctlRef.current?.input(msg);
    tap(send, code, takeMods());
  };
  const [hint, setHint] = useState(true);
  const [rtt, setRtt] = useState<number | null>(null);
  const [quality, setQuality] = useState<Quality | null>(null);
  const [features, setFeatures] = useState<Features>({ relay: false, autoRelay: false, sound: false, view: false });
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const choose = (change: Partial<Prefs>, apply: (ctl: RemoteController) => void) => {
    setPrefs((p) => ({ ...p, ...change }));
    if (ctlRef.current) apply(ctlRef.current);
  };
  // The account's relays, to pick one in the connection menu (signed in only:
  // a share link or connect link may be opened without an account).
  const [relays, setRelays] = useState<RelayChoices | null>(null);
  const [relayRtt, setRelayRtt] = useState<Record<string, number | null>>({});
  useEffect(() => {
    if (shareToken) return;
    let gone = false;
    api<RelayChoices>('GET', '/api/me/relay').then(
      (r) => {
        if (gone) return;
        setRelays(r);
        if (r.relays.length < 2) return;
        for (const { id, stun } of r.relays) {
          if (stun.length) void regionRtt(stun).then((ms) => !gone && setRelayRtt((m) => ({ ...m, [id]: ms })));
        }
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [shareToken]);
  const chooseRelay = async (choice: string | null) => {
    try {
      setRelays(await api<RelayChoices>('POST', '/api/me/relay', { choice }));
      ctlRef.current?.relayChanged();
    } catch (e) {
      console.warn('relay choice', e);
    }
  };
  const connection = {
    relays,
    relayRtt,
    onRelay: (choice: string | null) => void chooseRelay(choice),
    quality,
    prefs,
    features,
    onRoute: (route: Prefs['route']) => choose({ route }, (c) => c.setRoute(route)),
    onScale: (scale: Prefs['scale']) => choose({ scale }, (c) => c.setScale(scale)),
    onSound: (sound: boolean) => choose({ sound }, (c) => c.setSound(sound)),
    onPicture: (picture: Prefs['picture']) => choose({ picture }, (c) => c.setPicture(picture)),
    onFps: (fps: Prefs['fps']) => choose({ fps }, (c) => c.setFps(fps)),
  };
  const [name, setName] = useState<string | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const shared = room !== null && room.people.length > 1;
  const notice = controlNotice(room, busy);
  const people = room && shared && (
    <PeopleItems room={room} onTake={() => ctlRef.current?.takeControl()} onRelease={() => ctlRef.current?.releaseControl()} />
  );

  // A refusal shows for a few seconds.
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => setBusy(null), 3000);
    return () => clearTimeout(t);
  }, [busy]);

  // The desktop's name for the phone header, when this account can see it
  // (a connect link or share link may be opened without one).
  useEffect(() => {
    if (!touch || !validId || shareToken) return;
    api<{ device: { name: string } }>('GET', `/api/devices/${deviceId}`).then(
      ({ device }) => setName(device.name),
      () => setName(null),
    );
  }, [touch, deviceId, validId, shareToken]);

  // Keep the key out of history and screenshots of the address bar.
  useEffect(() => {
    if (validId && !shareToken && location.hash) history.replaceState(null, '', `/c/${deviceId}${location.search}`);
  }, [deviceId, validId, shareToken]);

  useEffect(() => {
    if (!validId || !secure) return;
    const ctl = new RemoteController(deviceId, key, {
      video: videoRef.current!,
      cursorImg: cursorRef.current!,
      pointers: pointersRef.current!,
      transfers: transfersRef.current!,
      onStatus: setStatus,
      onToolbar: setToolbar,
      statsVisible: () => statsOn.current,
      onStats: setStatsText,
      onRtt: setRtt,
      onQuality: setQuality,
      onFeatures: setFeatures,
      onRoom: setRoom,
      onBusy: setBusy,
      onLoginNeeded: () => location.assign(`/login?next=${encodeURIComponent(`/c/${deviceId}`)}`),
      onKeyRejected: () => {
        try {
          sessionStorage.removeItem(keySlot(deviceId));
        } catch {
          // storage blocked
        }
      },
    }, shareToken);
    ctlRef.current = ctl;
    ctl.start();
    return () => {
      ctl.stop();
      ctlRef.current = null;
    };
  }, [deviceId, key, validId, secure, shareToken]);

  useEffect(() => makeDraggable(toolbarRef.current!, gripRef.current!), []);

  useEffect(() => {
    if (!touch || !keysRef.current) return;
    return attachSoftKeyboard(
      keysRef.current,
      (msg) => ctlRef.current?.input(msg),
      () => ({ textInput: ctlRef.current?.typesText ?? false, mods: takeMods() }),
    );
    // The field exists only once the session's toolbar shows.
  }, [touch, toolbar]);

  function toggleKeys() {
    const f = keysRef.current;
    if (!f) return;
    if (keys) f.blur();
    else f.focus();
  }

  // Window resizes: refit the remote screen once the drag settles.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(() => ctlRef.current?.windowResized(), 600);
    };
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // Stats toggle: Ctrl+Alt+Shift+S.
  const toggleStats = () => {
    statsOn.current = !statsOn.current;
    setShowStats(statsOn.current);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && e.shiftKey && e.code === 'KeyS') toggleStats();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Dropping files anywhere uploads them to ~/Downloads on the remote.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e) || !ctlRef.current?.files) return;
      e.preventDefault();
      depth++;
      setDropping(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // allow dropping (otherwise the browser opens the file)
      e.dataTransfer!.dropEffect = ctlRef.current?.files ? 'copy' : 'none';
    };
    const leave = () => {
      if (--depth <= 0) {
        depth = 0;
        setDropping(false);
      }
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDropping(false);
      const { files, folders } = plainFiles(e.dataTransfer);
      ctlRef.current?.upload(files, folders);
      videoRef.current?.focus();
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  async function fullscreen() {
    if (document.fullscreenElement) return document.exitFullscreen();
    await document.documentElement.requestFullscreen().catch(() => {});
    // In fullscreen, Chromium lets us capture Esc, Alt-Tab, Meta, etc.
    const kb = (navigator as Navigator & { keyboard?: { lock?: () => Promise<void> } }).keyboard;
    await kb?.lock?.().catch(() => {});
    videoRef.current?.focus();
  }

  const shown: Status | null = !validId
    ? { text: 'Invalid link', detail: 'Open the full link printed by `rdesk-agent link`, including the part after #.', error: true }
    : !secure
      ? {
          text: 'HTTPS required',
          detail:
            'Browsers disable the crypto this page needs on plain http:// (except localhost). Serve rdesk over HTTPS, or tunnel it: ssh -L 8080:127.0.0.1:8080 <server> and open http://127.0.0.1:8080/c/…',
          error: true,
        }
      : status;

  return (
    <div className={`remote dark ${touch && toolbar ? 'touch' : ''} ${touch && toolbar && keys ? 'keys' : ''}`}>
      <video
        ref={videoRef}
        className="screen"
        autoPlay
        playsInline
        muted
        disablePictureInPicture
        onTouchStart={() => setHint(false)}
      />
      <img ref={cursorRef} className="rcursor" alt="" hidden />
      <div ref={pointersRef} className="pointers" aria-hidden />

      {shown && (
        <div role="status" aria-live="polite" className="fixed inset-0 z-10 grid place-items-center bg-background/85 p-4">
          <Card className="w-full max-w-md text-center">
            <CardContent className="grid gap-2">
              {!shown.error && !shown.idle && (
                <div className="mx-auto size-7 animate-spin rounded-full border-3 border-border border-t-primary" aria-hidden />
              )}
              <p className={shown.error ? 'font-medium text-destructive' : 'font-medium'}>{shown.text}</p>
              {shown.detail && <p className="text-sm text-muted-foreground">{shown.detail}</p>}
              {shown.error && (
                <a href={helpPage(getLang(), 'troubleshooting/#messages')} target="_blank" rel="noopener" className="text-sm text-muted-foreground underline underline-offset-4">
                  What does this mean?
                </a>
              )}
              {shown.idle && (
                <Button className="mx-auto mt-2" onClick={() => ctlRef.current?.resume()}>
                  {shown.action ?? 'Reconnect here'}
                </Button>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {touch && toolbar && (
        <>
          <header className="touchhead">
            <button
              type="button"
              aria-label="Leave session"
              onClick={() => {
                window.close(); // opened from the dashboard in its own window
                location.assign(shareToken ? '/' : `/desktops/${deviceId}`);
              }}
            >
              <ChevronLeft />
            </button>
            <span className="name">{name ?? 'Remote desktop'}</span>
            {rtt !== null && (
              <span className="rtt" title="Round trip to the remote machine">
                ● <b>{rtt}</b> ms
              </span>
            )}
          </header>
          {hint && <p className="touch-hint">Drag to move · tap to click · two fingers to scroll</p>}
          <textarea
            ref={keysRef}
            className="softkeys"
            aria-label="Type on the remote"
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            onFocus={() => setKeys(true)}
            onBlur={() => setKeys(false)}
          />
          {keys && (
            <div className="keysrow" role="toolbar" aria-label="Special keys" onPointerDown={(e) => e.preventDefault()}>
              {MOD_KEYS.map((m) => (
                <button
                  key={m.code}
                  type="button"
                  className={mods.includes(m.code) ? 'on' : ''}
                  aria-pressed={mods.includes(m.code)}
                  onClick={() => armMods(mods.includes(m.code) ? mods.filter((x) => x !== m.code) : [...mods, m.code])}
                >
                  {m.label}
                </button>
              ))}
              {SPECIAL_KEYS.map((k) => (
                <button key={k.code} type="button" aria-label={k.title ?? k.code} onClick={() => pressKey(k.code)}>
                  {k.label}
                </button>
              ))}
            </div>
          )}
          <nav className="touchbar" aria-label="Session controls">
            <button type="button" className={keys ? 'on' : ''} aria-pressed={keys} onPointerDown={(e) => e.preventDefault()} onClick={toggleKeys}>
              <Keyboard />
              Keys
            </button>
            <button type="button" onClick={() => ctlRef.current?.rightClick()}>
              <MousePointerClick />
              Right
            </button>
            <button type="button" onClick={() => ctlRef.current?.sendSas()}>
              <Power />
              Ctrl+Alt+Del
            </button>
            <button type="button" onClick={fullscreen}>
              <Maximize />
              Full
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button">
                  <Ellipsis />
                  More
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="dark max-h-[70dvh] w-64 overflow-y-auto">
                {people}
                {people && <DropdownMenuSeparator />}
                <ConnectionItems {...connection} />
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => ctlRef.current?.fit()}>
                  <Expand /> Fit remote screen to this one{shared ? ' (for everyone)' : ''}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => fileRef.current?.click()}>
                  <Upload /> Upload files
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={toggleStats}>
                  <BarChart3 /> {showStats ? 'Hide' : 'Show'} stats
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </nav>
        </>
      )}

      <div ref={toolbarRef} className="toolbar" hidden={!toolbar || touch}>
        <span ref={gripRef} className="grip" title="Drag to move (double-click to reset)" aria-hidden>
          <GripVertical className="size-4" />
        </span>
        <Button variant="ghost" size="icon" title="Fullscreen (captures Alt-Tab, Win key)" onClick={fullscreen}>
          <Maximize />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          title={shared ? 'Resize remote screen to this window (for everyone watching)' : 'Resize remote screen to this window'}
          onClick={() => ctlRef.current?.fit()}
        >
          <Expand />
        </Button>
        <Button variant="ghost" size="icon" title="Send Ctrl+Alt+Del (Windows: lock screen, sign-in, Task Manager)" onClick={() => ctlRef.current?.sendSas()}>
          <Keyboard />
        </Button>
        <Button variant="ghost" size="icon" title="Upload files to ~/Downloads on the remote (or drop them anywhere)" onClick={() => fileRef.current?.click()}>
          <Upload />
        </Button>
        <Button variant="ghost" size="icon" title="Show stats (Ctrl+Alt+Shift+S)" onClick={toggleStats}>
          <BarChart3 />
        </Button>
        {people && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" title="Who is watching" className="gap-1 px-2">
                <Users /> {room!.people.length}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="dark w-64">
              {people}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <ConnectionMenu {...connection}>
          <Button variant="ghost" size="icon" title={quality?.text ?? 'Connection'} aria-label="Connection">
            <QualityDot quality={quality} />
          </Button>
        </ConnectionMenu>
      </div>

      {notice && toolbar && (
        <p role="status" className={`collab ${busy ? 'busy' : ''} ${touch ? 'touch' : ''}`}>
          {notice}
        </p>
      )}
      {showStats && <pre className="stats">{statsText}</pre>}
      <div ref={transfersRef} className="transfers" />
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length) ctlRef.current?.upload(files, 0);
          e.target.value = '';
          videoRef.current?.focus();
        }}
      />
      {dropping && (
        <div className="dropzone">
          <div className="rounded-lg bg-card px-5 py-3.5 text-base">Drop to upload to ~/Downloads on the remote</div>
        </div>
      )}
    </div>
  );
}
