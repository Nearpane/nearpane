import { Check, ChevronsUpDown, CircleHelp, CircleUser, History, LogOut, Monitor, Plus, Users } from 'lucide-react';
import { createContext, type FormEvent, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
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
import { ApiError, api, type User, type Workspace } from '@/lib/api';
import { rememberedWorkspace, rememberWorkspace } from '@/lib/workspace';

/** The signed-in app around every page: who you are, your workspaces, and the one in view. */
interface Shell {
  user: User;
  workspaces: Workspace[];
  current: Workspace;
  select: (id: string) => void;
  reloadWorkspaces: () => Promise<void>;
}

const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const s = useContext(ShellContext);
  if (!s) throw new Error('useShell outside AppShell');
  return s;
}

export const wsLabel = (w: Workspace) => (w.personal ? 'Personal' : w.name);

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

function NavItem({ to, icon, children, end }: { to: string; icon: ReactNode; children: ReactNode; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `flex h-9 shrink-0 items-center gap-2.5 rounded-sm px-2.5 text-sm font-medium transition-colors [&_svg]:size-4 ${
          isActive ? 'bg-surface-sunken text-ink shadow-[inset_2px_0_0_var(--ink)]' : 'text-ink-muted hover:bg-surface-sunken hover:text-ink'
        }`
      }
    >
      {icon}
      {children}
    </NavLink>
  );
}

/**
 * The app layout: a sidebar (logo, workspace switcher, navigation, account)
 * and the page. `workspaceId` pins the workspace for pages that belong to one.
 */
export default function AppShell({ workspaceId, children }: { workspaceId?: string; children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<User | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(workspaceId ?? null);
  const [error, setError] = useState('');
  const [newTeam, setNewTeam] = useState(false);

  const reloadWorkspaces = useCallback(async () => {
    const { workspaces } = await api<{ workspaces: Workspace[] }>('GET', '/api/workspaces');
    setWorkspaces(workspaces);
    setCurrentId((id) => {
      const want = id ?? rememberedWorkspace();
      return workspaces.find((w) => w.id === want)?.id ?? workspaces.find((w) => w.personal)?.id ?? workspaces[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    api<{ user: User }>('GET', '/api/me')
      .then(({ user }) => {
        setUser(user);
        return reloadWorkspaces();
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) navigate(`/login?next=${encodeURIComponent(location.pathname)}`, { replace: true });
        else setError((e as Error).message);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);

  useEffect(() => {
    if (workspaceId) setCurrentId(workspaceId);
  }, [workspaceId]);

  useEffect(() => {
    if (currentId) rememberWorkspace(currentId);
  }, [currentId]);

  const current = workspaces.find((w) => w.id === currentId) ?? null;

  function select(id: string) {
    setCurrentId(id);
    rememberWorkspace(id);
    // Stay in the same section where it exists for the new workspace.
    const w = workspaces.find((x) => x.id === id);
    if (location.pathname.startsWith('/activity/')) navigate(`/activity/${id}`);
    else if (location.pathname.startsWith('/teams/') && w && !w.personal) navigate(`/teams/${id}`);
    else if (location.pathname !== '/') navigate('/');
  }

  async function logout() {
    await api('POST', '/api/logout', {}).catch(() => {});
    navigate('/login', { replace: true });
  }

  if (!user || !current) {
    return (
      <div className="grid min-h-svh place-items-center bg-background p-6">
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : (
          <span className="size-6 animate-spin rounded-full border-2 border-line border-t-ink" aria-label="Loading" />
        )}
      </div>
    );
  }

  return (
    <ShellContext.Provider value={{ user, workspaces, current, select, reloadWorkspaces }}>
      <div className="min-h-svh bg-background md:flex">
        <aside className="sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-3 md:h-svh md:w-60 md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch md:gap-1 md:border-r md:border-b-0 md:px-3 md:py-4">
          <Link to="/" className="mr-auto px-1.5 md:mr-0 md:mb-4" aria-label="rdesk, desktops">
            <Logo />
          </Link>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="h-10 max-w-56 justify-start gap-2 px-2 md:mb-4 md:max-w-none">
                <span className="grid size-6 shrink-0 place-items-center rounded-sm bg-surface-sunken text-ink [&_svg]:size-3.5">
                  {current.personal ? <Monitor /> : <Users />}
                </span>
                <span className="min-w-0 flex-1 text-left">
                  <span className="block truncate text-sm leading-tight font-medium">{wsLabel(current)}</span>
                  <span className="hidden text-xs leading-tight text-ink-muted md:block">
                    {current.personal ? 'Just you' : `${current.members} member${current.members === 1 ? '' : 's'} · ${current.role}`}
                  </span>
                </span>
                <ChevronsUpDown className="opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
              {workspaces.map((w) => (
                <DropdownMenuItem key={w.id} onSelect={() => select(w.id)}>
                  {w.personal ? <Monitor /> : <Users />}
                  <span className="flex-1 truncate">{wsLabel(w)}</span>
                  <span className="font-mono text-xs text-muted-foreground">{w.devices}</span>
                  {w.id === current.id && <Check />}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setNewTeam(true)}>
                <Plus /> New team…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <nav aria-label="Main" className="order-last flex w-full gap-1 overflow-x-auto md:order-none md:w-auto md:flex-col md:overflow-visible">
            <span className="hidden px-2.5 pb-1 font-mono text-[11px] font-semibold tracking-[0.08em] text-ink-muted uppercase md:block">Workspace</span>
            <NavItem to="/" end icon={<Monitor />}>
              Desktops
            </NavItem>
            <NavItem to={`/activity/${current.id}`} icon={<History />}>
              Activity
            </NavItem>
            {!current.personal && (
              <NavItem to={`/teams/${current.id}`} icon={<Users />}>
                Members
              </NavItem>
            )}
            <span className="hidden px-2.5 pt-4 pb-1 font-mono text-[11px] font-semibold tracking-[0.08em] text-ink-muted uppercase md:block">You</span>
            <NavItem to="/account" icon={<CircleUser />}>
              Account
            </NavItem>
            <NavItem to="/help" icon={<CircleHelp />}>
              Help
            </NavItem>
          </nav>

          <div className="hidden md:mt-auto md:flex md:items-center md:gap-2 md:border-t md:border-line md:px-1 md:pt-3">
            <span className="grid size-7 shrink-0 place-items-center rounded-full border border-line bg-surface-sunken text-[11px] font-semibold uppercase">
              {user.email.slice(0, 2)}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-ink-muted" title={user.email}>
              {user.email}
            </span>
            <Button variant="ghost" size="icon-sm" aria-label="Log out" title="Log out" onClick={logout}>
              <LogOut />
            </Button>
          </div>
          <Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Log out" title="Log out" onClick={logout}>
            <LogOut />
          </Button>
        </aside>

        <div className="min-w-0 flex-1">{children}</div>
      </div>

      <NewTeamDialog
        open={newTeam}
        onOpenChange={setNewTeam}
        onCreated={(w) => {
          setNewTeam(false);
          setWorkspaces((ws) => [...ws, w]);
          select(w.id);
          setCurrentId(w.id);
        }}
      />
    </ShellContext.Provider>
  );
}
