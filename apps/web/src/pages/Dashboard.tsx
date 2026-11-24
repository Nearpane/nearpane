import { LogOut, Monitor, Plus, Settings2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ApiError, api, type Device, type User } from '@/lib/api';
import AddDesktopDialog from './AddDesktopDialog';
import SettingsDialog from './SettingsDialog';

const REFRESH_MS = 5000;

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function status(d: Device) {
  if (!d.online) return { dot: 'bg-muted-foreground/50', text: `Offline · seen ${ago(d.lastSeen)}` };
  if (d.active) return { dot: 'bg-amber-400', text: 'In use' };
  return { dot: 'bg-emerald-400', text: 'Online' };
}

export default function Dashboard() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Device | null>(null);
  const known = useRef<Set<string> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { devices } = await api<{ devices: Device[] }>('GET', '/api/devices');
      setDevices(devices);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true });
      setError(`Couldn't load desktops: ${(e as Error).message}`);
    }
  }, [navigate]);

  useEffect(() => {
    api<{ user: User }>('GET', '/api/me')
      .then(({ user }) => {
        setUser(user);
        void refresh();
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) navigate('/login', { replace: true });
        else setError((e as Error).message);
      });
  }, [navigate, refresh]);

  useEffect(() => {
    if (!user) return;
    const t = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(t);
  }, [user, refresh]);

  async function logout() {
    await api('POST', '/api/logout', {}).catch(() => {});
    navigate('/login', { replace: true });
  }

  function openAdd() {
    known.current = new Set((devices ?? []).map((d) => d.id));
    setAdding(true);
  }
  // A desktop that appeared while "Add desktop" was open.
  const joined = adding && known.current ? (devices ?? []).find((d) => !known.current!.has(d.id)) : undefined;

  if (!user) return <div className="min-h-svh bg-background" />;

  return (
    <div className="min-h-svh bg-background">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b bg-background/80 px-5 py-3 backdrop-blur">
        <span className="font-semibold">rdesk</span>
        <span className="flex-1" />
        <span className="hidden text-sm text-muted-foreground sm:inline">{user.email}</span>
        <Button variant="ghost" size="sm" onClick={logout}>
          <LogOut /> Log out
        </Button>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Desktops</h1>
          <Button onClick={openAdd}>
            <Plus /> Add desktop
          </Button>
        </div>
        {error && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {error}
          </p>
        )}

        {devices?.length === 0 && (
          <Card>
            <CardContent className="py-10 text-center">
              <Monitor className="mx-auto mb-3 size-8 text-muted-foreground" />
              <h2 className="mb-1 font-medium">No desktops yet</h2>
              <p className="mx-auto max-w-md text-sm text-muted-foreground">
                Install the agent on a machine with a token from <b>Add desktop</b>, and it shows up here with its status.
              </p>
            </CardContent>
          </Card>
        )}

        <ul className="grid gap-2.5">
          {devices?.map((d) => {
            const st = status(d);
            const linkOnly = d.info.access === 'link';
            const meta = [
              st.text,
              d.info.hostname && d.info.hostname !== d.name ? d.info.hostname : null,
              d.info.desktop || d.info.os,
              d.info.screen ? `${d.info.screen[0]}×${d.info.screen[1]}` : null,
              d.info.version ? `v${d.info.version}` : null,
            ].filter(Boolean);
            return (
              <li key={d.id}>
                <Card className="py-3.5">
                  <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5">
                        <span className={`size-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
                        <span className="truncate font-medium">{d.name}</span>
                        {linkOnly && (
                          <Badge variant="outline" title="Set to link only on that machine: only its connect link works">
                            Link only
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5 pl-5 text-xs text-muted-foreground">
                        {meta.map((m) => (
                          <span key={m}>{m}</span>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pl-5 sm:pl-0">
                      <Button variant="ghost" size="sm" onClick={() => setEditing(d)}>
                        <Settings2 /> Settings
                      </Button>
                      <Button
                        size="sm"
                        disabled={!d.online || linkOnly}
                        title={linkOnly ? 'Link only: open it with its connect link' : d.online ? undefined : 'Offline'}
                        onClick={() => window.open(`/c/${d.id}`, `rdesk-${d.id}`)}
                      >
                        Connect
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      </main>

      <AddDesktopDialog open={adding} onOpenChange={setAdding} joined={joined} />
      <SettingsDialog
        device={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void refresh();
        }}
      />
    </div>
  );
}
