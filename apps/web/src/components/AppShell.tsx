import { Check, ChevronsUpDown, CircleHelp, CircleUser, History, LogOut, Menu, Monitor, Plus, Users, X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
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

function NavItem({ to, icon, children, end, count, big }: { to: string; icon: ReactNode; children: ReactNode; end?: boolean; count?: number; big?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `flex shrink-0 items-center gap-2.5 px-3 font-semibold uppercase tracking-wide transition-colors [&_svg]:size-4 ${big ? 'h-[52px] text-base' : 'h-10 text-sm'} ${
          isActive ? 'bg-tally font-extrabold text-on-tally italic' : 'text-ink-muted hover:bg-surface hover:text-ink'
        }`
      }
    >
      {icon}
      {children}
      {count !== undefined && <span className="ml-auto font-mono text-xs font-semibold not-italic">{count}</span>}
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
  const [menu, setMenu] = useState(false);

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

  // The phone menu closes once a link in it has taken you somewhere.
  useEffect(() => setMenu(false), [location.pathname]);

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
        <header className="sticky top-0 z-20 flex h-14 items-center gap-1 border-b-2 border-ink bg-canvas pr-2 pl-1 md:hidden">
          <Button variant="ghost" size="icon" className="size-11 [&_svg]:size-[22px]" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(true)}>
            <Menu />
          </Button>
          <Link to="/" aria-label="rdesk, desktops">
            <Logo />
          </Link>
          <span className="flex-1" />
          <span className="max-w-[45%] truncate kicker text-ink-muted">{wsLabel(current)}</span>
        </header>

        <DialogPrimitive.Root open={menu} onOpenChange={setMenu}>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 data-open:animate-in data-open:fade-in-0 md:hidden" />
            <DialogPrimitive.Content className="fixed inset-y-0 left-0 z-50 flex w-[min(320px,85vw)] flex-col gap-1.5 overflow-y-auto border-r-2 border-ink bg-canvas px-3.5 pt-1.5 pb-[max(18px,env(safe-area-inset-bottom))] shadow-[8px_0_0_var(--tally)] outline-none data-open:animate-in data-open:slide-in-from-left md:hidden">
              <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">Workspaces and pages</DialogPrimitive.Description>
              <div className="-mx-2.5 mb-2.5 flex items-center gap-1">
                <DialogPrimitive.Close asChild>
                  <Button variant="ghost" size="icon" className="size-11 [&_svg]:size-[22px]" aria-label="Close menu">
                    <X />
                  </Button>
                </DialogPrimitive.Close>
                <Logo />
              </div>

              <span className="kicker text-ink-muted">Workspaces</span>
              {workspaces.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  aria-current={w.id === current.id || undefined}
                  onClick={() => {
                    select(w.id);
                    setMenu(false);
                  }}
                  className={`flex h-[52px] shrink-0 items-center gap-2.5 border-2 px-3 text-left ${w.id === current.id ? 'border-ink' : 'border-line'}`}
                >
                  <span className={`grid size-[26px] shrink-0 -skew-x-12 place-items-center text-[11px] font-black ${w.id === current.id ? 'bg-tally text-on-tally' : 'bg-surface-sunken'}`}>
                    {w.personal ? 'ME' : w.name.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="grid min-w-0 flex-1 leading-tight">
                    <b className="truncate">{wsLabel(w)}</b>
                    <span className="truncate text-xs text-ink-muted">{w.personal ? 'Just you' : `${w.members} member${w.members === 1 ? '' : 's'} · ${w.role}`}</span>
                  </span>
                  <span className="font-mono text-xs">{w.devices}</span>
                </button>
              ))}
              <button
                type="button"
                className="w-fit pt-1.5 pb-2.5 kicker text-ink hover:text-tally-text"
                onClick={() => {
                  setMenu(false);
                  setNewTeam(true);
                }}
              >
                + New team
              </button>

              <nav aria-label="Main" className="grid gap-1">
                <span className="pt-1.5 kicker text-ink-muted">{wsLabel(current)}</span>
                <NavItem big to="/" end icon={<Monitor />} count={current.devices}>
                  Desktops
                </NavItem>
                <NavItem big to={`/activity/${current.id}`} icon={<History />}>
                  Activity
                </NavItem>
                {!current.personal && (
                  <NavItem big to={`/teams/${current.id}`} icon={<Users />} count={current.members}>
                    Members
                  </NavItem>
                )}
                <span className="pt-2.5 kicker text-ink-muted">You</span>
                <NavItem big to="/account" icon={<CircleUser />}>
                  Account
                </NavItem>
                <NavItem big to="/help" icon={<CircleHelp />}>
                  Help
                </NavItem>
              </nav>

              <span className="flex-1" />
              <div className="flex items-center gap-2.5 border-t-2 border-line pt-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-surface-sunken text-[11px] font-semibold uppercase">
                  {user.email.slice(0, 2)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-ink-muted">{user.email}</span>
                <Button variant="outline" size="sm" className="h-10 border-2 border-ink" onClick={logout}>
                  Log out
                </Button>
              </div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>

        <aside className="sticky top-0 z-20 hidden h-svh w-64 shrink-0 flex-col gap-1 border-r-2 border-ink bg-canvas px-3 py-4 md:flex">
          <Link to="/" className="mb-4 px-1.5" aria-label="rdesk, desktops">
            <Logo />
          </Link>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="mb-4 h-11 justify-start gap-2 border-2 border-ink px-2">
                <span className="grid size-6 shrink-0 -skew-x-12 place-items-center bg-tally text-on-tally [&_svg]:size-3.5 [&_svg]:skew-x-12">
                  {current.personal ? <Monitor /> : <Users />}
                </span>
                <span className="min-w-0 flex-1 text-left">
                  <span className="block truncate text-sm leading-tight font-medium">{wsLabel(current)}</span>
                  <span className="block text-xs leading-tight text-ink-muted">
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

          <nav aria-label="Main" className="flex flex-col gap-1">
            <span className="px-2.5 pb-1 kicker text-ink-muted uppercase">Workspace</span>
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
            <span className="px-2.5 pt-4 pb-1 kicker text-ink-muted uppercase">You</span>
            <NavItem to="/account" icon={<CircleUser />}>
              Account
            </NavItem>
            <NavItem to="/help" icon={<CircleHelp />}>
              Help
            </NavItem>
          </nav>

          <div className="mt-auto flex items-center gap-2 border-t border-line px-1 pt-3">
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
