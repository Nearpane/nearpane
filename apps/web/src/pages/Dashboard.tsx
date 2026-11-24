import { Check, ChevronsUpDown, CircleHelp, LogOut, Monitor, Plus, Settings2, Users } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { ApiError, api, canManage, type Device, type User, type Workspace, versionText } from '@/lib/api';
import AddDesktopDialog from './AddDesktopDialog';
import SettingsDialog from './SettingsDialog';

const REFRESH_MS = 5000;
const CURRENT_KEY = 'rdesk.workspace';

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

const wsLabel = (w: Workspace) => (w.personal ? 'Personal' : w.name);

/** The workspace shown last time in this browser, else the personal one. */
export function rememberWorkspace(id: string) {
  try {
    localStorage.setItem(CURRENT_KEY, id);
  } catch {
    // storage blocked
  }
}
function remembered(): string | null {
  try {
    return localStorage.getItem(CURRENT_KEY);
  } catch {
    return null;
  }
}

function NewTeamDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (w: Workspace) => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (open) {
      setName('');
      setError('');
    }
  }, [open]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const { workspace } = await api<{ workspace: Workspace }>('POST', '/api/workspaces', { name });
      onCreated(workspace);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>New team</DialogTitle>
            <DialogDescription>A shared workspace: invite people, and its desktops are theirs to see and use.</DialogDescription>
          </DialogHeader>
          <Input autoFocus placeholder="Team name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!name.trim()}>
              Create team
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function Dashboard() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [newTeam, setNewTeam] = useState(false);
  const [editing, setEditing] = useState<Device | null>(null);
  const known = useRef<Set<string> | null>(null);

  const current = workspaces.find((w) => w.id === currentId) ?? null;

  const loadWorkspaces = useCallback(async () => {
    const { workspaces } = await api<{ workspaces: Workspace[] }>('GET', '/api/workspaces');
    setWorkspaces(workspaces);
    setCurrentId((id) => {
      const want = id ?? remembered();
      return workspaces.find((w) => w.id === want)?.id ?? workspaces.find((w) => w.personal)?.id ?? workspaces[0]?.id ?? null;
    });
  }, []);

  const refresh = useCallback(async () => {
    if (!currentId) return;
    try {
      const { devices } = await api<{ devices: Device[] }>('GET', `/api/devices?workspace=${currentId}`);
      setDevices(devices);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return navigate('/login', { replace: true });
      setError(`Couldn't load desktops: ${(e as Error).message}`);
    }
  }, [navigate, currentId]);

  useEffect(() => {
    api<{ user: User }>('GET', '/api/me')
      .then(({ user }) => {
        setUser(user);
        return loadWorkspaces();
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) navigate('/login', { replace: true });
        else setError((e as Error).message);
      });
  }, [navigate, loadWorkspaces]);

  useEffect(() => {
    if (!currentId) return;
    rememberWorkspace(currentId);
    setDevices(null);
    void refresh();
    const t = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(t);
  }, [currentId, refresh]);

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

  if (!user || !current) {
    return (
      <div className="min-h-svh bg-background p-6">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  }

  const manage = canManage(current.role);

  return (
    <div className="min-h-svh bg-background">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b bg-background/80 px-5 py-3 backdrop-blur">
        <span className="font-semibold">rdesk</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="max-w-56">
              {current.personal ? <Monitor /> : <Users />}
              <span className="truncate">{wsLabel(current)}</span>
              <ChevronsUpDown className="opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
            {workspaces.map((w) => (
              <DropdownMenuItem key={w.id} onSelect={() => setCurrentId(w.id)}>
                {w.personal ? <Monitor /> : <Users />}
                <span className="flex-1 truncate">{wsLabel(w)}</span>
                {!w.personal && <span className="text-xs text-muted-foreground">{w.role}</span>}
                {w.id === current.id && <Check />}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setNewTeam(true)}>
              <Plus /> New team…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="flex-1" />
        <span className="hidden text-sm text-muted-foreground sm:inline">{user.email}</span>
        <Button variant="ghost" size="sm" asChild>
          <Link to="/help">
            <CircleHelp /> Help
          </Link>
        </Button>
        <Button variant="ghost" size="sm" onClick={logout}>
          <LogOut /> Log out
        </Button>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold">{current.personal ? 'Desktops' : current.name}</h1>
            {!current.personal && (
              <p className="text-sm text-muted-foreground">
                Team · {current.members} member{current.members === 1 ? '' : 's'} · you are {current.role}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            {!current.personal && (
              <Button variant="outline" asChild>
                <Link to={`/teams/${current.id}`}>
                  <Users /> Members
                </Link>
              </Button>
            )}
            {manage && (
              <Button onClick={openAdd}>
                <Plus /> Add desktop
              </Button>
            )}
          </div>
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
              <h2 className="mb-1 font-medium">No desktops {current.personal ? 'yet' : 'in this team yet'}</h2>
              <p className="mx-auto max-w-md text-sm text-muted-foreground">
                {manage ? (
                  <>
                    Install the agent on a machine with a token from <b>Add desktop</b>, or move one here from its settings.
                  </>
                ) : (
                  'An admin or owner of this team can add desktops.'
                )}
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
              versionText(d.info),
            ].filter(Boolean);
            return (
              <li key={d.id}>
                <Card className="py-3.5">
                  <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className={`size-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
                        <span className="max-w-[calc(100%-1.25rem)] truncate font-medium">{d.name}</span>
                        {d.info.update?.ready ? (
                          <Badge variant="secondary" title="Downloaded; it switches once nobody is connected">
                            Update ready
                          </Badge>
                        ) : (
                          d.update?.available && (
                            <Badge variant="secondary" title={`${versionText(d.update.latest!)} is available (Settings: Update now)`}>
                              Update available
                            </Badge>
                          )
                        )}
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
                        <Settings2 /> {canManage(d.role) ? 'Settings' : 'Details'}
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

      <AddDesktopDialog open={adding} onOpenChange={setAdding} joined={joined} workspaceId={current.id} />
      <NewTeamDialog
        open={newTeam}
        onOpenChange={setNewTeam}
        onCreated={(w) => {
          setNewTeam(false);
          setWorkspaces((ws) => [...ws, w]);
          setCurrentId(w.id);
        }}
      />
      <SettingsDialog
        device={editing}
        workspaces={workspaces}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void refresh();
          void loadWorkspaces();
        }}
      />
    </div>
  );
}
