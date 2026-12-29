import { Check, ChevronsUpDown, CircleHelp, CircleUser, History, Languages, LogOut, Menu, Monitor, Plus, Users, X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { createContext, type FormEvent, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { LangSwitch } from '@/components/LangSwitch';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { ApiError, api, type User, type Workspace } from '@/lib/api';
import { LANG_NAME, LANGS, setLang, useCurrentLang } from '@/lib/i18n';
import { helpPage } from '@/lib/pages';
import { tr, useT } from '@/lib/t';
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

export const wsLabel = (w: Workspace) => (w.personal ? tr('common.personal') : w.name);

/** "3 members · admin", or "Just you". */
const wsDetail = (w: Workspace) =>
  w.personal ? tr('shell.justYou') : tr('shell.members', { n: w.members, role: tr(`role.${w.role}`) });

function NewTeamDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (w: Workspace) => void }) {
  const t = useT();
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
            <DialogTitle>{t('shell.newTeam')}</DialogTitle>
            <DialogDescription>{t('shell.newTeamDesc')}</DialogDescription>
          </DialogHeader>
          <Input autoFocus placeholder={t('shell.teamName')} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!name.trim()}>
              {t('shell.createTeam')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NavItem({ to, icon, children, end, count, big, page }: { to: string; icon: ReactNode; children: ReactNode; end?: boolean; count?: number; big?: boolean; /** A static page, not an app route: a full page load. */ page?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      reloadDocument={page}
      className={({ isActive }) =>
        `flex shrink-0 items-center gap-2.5 rounded-lg px-3 font-semibold transition-colors [&_svg]:size-4 ${big ? 'h-[52px] text-base' : 'h-9 text-sm'} ${
          isActive ? 'bg-ink text-canvas' : 'text-ink-muted hover:bg-surface-sunken hover:text-ink'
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
  const t = useT();
  const lang = useCurrentLang();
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

  // Emails come in the language the app is used in. Not worth an error if it fails: the next visit tries again.
  useEffect(() => {
    if (!user || user.lang === lang) return;
    api('POST', '/api/me/lang', { lang }).then(
      () => setUser((u) => u && { ...u, lang }),
      () => {},
    );
  }, [user, lang]);

  const title = t(({ activity: 'nav.activity', teams: 'nav.members', account: 'nav.account' } as const)[location.pathname.split('/')[1]] ?? 'nav.desktops');
  useEffect(() => {
    document.title = `${title} · Tabdoor`;
  }, [title]);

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
          <span className="size-6 animate-spin rounded-full border-2 border-line border-t-ink" aria-label={t('shell.loading')} />
        )}
      </div>
    );
  }

  return (
    <ShellContext.Provider value={{ user, workspaces, current, select, reloadWorkspaces }}>
      <div className="min-h-svh bg-background">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-1 border-b border-line bg-surface/85 pr-2 pl-1 backdrop-blur-md md:hidden">
          <Button variant="ghost" size="icon" className="size-11 [&_svg]:size-[22px]" aria-label={t('shell.menu')} aria-expanded={menu} onClick={() => setMenu(true)}>
            <Menu />
          </Button>
          <Link to="/" aria-label={t('shell.home')}>
            <Logo />
          </Link>
          <span className="flex-1" />
          <span className="max-w-[45%] truncate kicker">{wsLabel(current)}</span>
        </header>

        <DialogPrimitive.Root open={menu} onOpenChange={setMenu}>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 data-open:animate-in data-open:fade-in-0 md:hidden" />
            <DialogPrimitive.Content className="fixed inset-y-0 left-0 z-50 flex w-[min(320px,85vw)] flex-col gap-1.5 overflow-y-auto rounded-r-3xl bg-canvas px-3.5 pt-1.5 pb-[max(18px,env(safe-area-inset-bottom))] shadow-float outline-none data-open:animate-in data-open:slide-in-from-left md:hidden">
              <DialogPrimitive.Title className="sr-only">{t('shell.menu')}</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">{t('shell.menuDesc')}</DialogPrimitive.Description>
              <div className="-mx-2.5 mb-2.5 flex items-center gap-1">
                <DialogPrimitive.Close asChild>
                  <Button variant="ghost" size="icon" className="size-11 [&_svg]:size-[22px]" aria-label={t('shell.closeMenu')}>
                    <X />
                  </Button>
                </DialogPrimitive.Close>
                <Logo />
              </div>

              <span className="kicker">{t('shell.workspaces')}</span>
              {workspaces.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  aria-current={w.id === current.id || undefined}
                  onClick={() => {
                    select(w.id);
                    setMenu(false);
                  }}
                  className={`flex h-[56px] shrink-0 items-center gap-2.5 rounded-xl border bg-surface px-3 text-left ${w.id === current.id ? 'border-ink ring-2 ring-tally' : 'border-line'}`}
                >
                  <span className={`grid size-[28px] shrink-0 place-items-center rounded-lg text-[11px] font-black ${w.id === current.id ? 'bg-tally text-on-tally' : 'bg-surface-sunken'}`}>
                    {w.personal ? t('shell.me') : w.name.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="grid min-w-0 flex-1 leading-tight">
                    <b className="truncate">{wsLabel(w)}</b>
                    <span className="truncate text-xs text-ink-muted">{wsDetail(w)}</span>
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
                {t('shell.newTeamLink')}
              </button>

              <nav aria-label={t('shell.main')} className="grid gap-1">
                <span className="pt-1.5 kicker">{wsLabel(current)}</span>
                <NavItem big to="/" end icon={<Monitor />} count={current.devices}>
                  {t('nav.desktops')}
                </NavItem>
                <NavItem big to={`/activity/${current.id}`} icon={<History />}>
                  {t('nav.activity')}
                </NavItem>
                {!current.personal && (
                  <NavItem big to={`/teams/${current.id}`} icon={<Users />} count={current.members}>
                    {t('nav.members')}
                  </NavItem>
                )}
                <span className="pt-2.5 kicker">{t('shell.you')}</span>
                <NavItem big to="/account" icon={<CircleUser />}>
                  {t('nav.account')}
                </NavItem>
                <NavItem big page to={helpPage(lang)} icon={<CircleHelp />}>
                  {t('nav.help')}
                </NavItem>
              </nav>

              <span className="flex-1" />
              <div className="flex items-center justify-between gap-2.5 pt-2">
                <span className="kicker">{t('common.language')}</span>
                <LangSwitch lang={lang} onChange={setLang} />
              </div>
              <div className="flex items-center gap-2.5 border-t border-line pt-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-surface-sunken text-[11px] font-semibold uppercase">
                  {user.email.slice(0, 2)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-ink-muted">{user.email}</span>
                <Button variant="outline" size="sm" className="h-10" onClick={logout}>
                  {t('shell.logout')}
                </Button>
              </div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>

        <header className="sticky top-0 z-20 hidden border-b border-line bg-surface/85 backdrop-blur-md md:block">
          <div className="mx-auto flex h-16 max-w-[1360px] items-center gap-4 px-8">
            <Link to="/" aria-label={t('shell.home')}>
              <Logo />
            </Link>
            <span className="h-6 w-px bg-line" />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" size="sm" className="max-w-56 gap-2 pr-2 pl-1.5">
                  <span className="grid size-6 shrink-0 place-items-center rounded-md bg-tally text-on-tally [&_svg]:size-3.5">
                    {current.personal ? <Monitor /> : <Users />}
                  </span>
                  <span className="min-w-0 truncate">{wsLabel(current)}</span>
                  <ChevronsUpDown className="opacity-50" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuLabel>{t('shell.workspaces')}</DropdownMenuLabel>
                {workspaces.map((w) => (
                  <DropdownMenuItem key={w.id} onSelect={() => select(w.id)}>
                    {w.personal ? <Monitor /> : <Users />}
                    <span className="grid min-w-0 flex-1 leading-tight">
                      <span className="truncate">{wsLabel(w)}</span>
                      <span className="truncate text-xs text-muted-foreground">{wsDetail(w)}</span>
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">{w.devices}</span>
                    {w.id === current.id && <Check />}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setNewTeam(true)}>
                  <Plus /> {t('shell.newTeamItem')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <nav aria-label={t('shell.main')} className="ml-2 flex flex-1 items-center gap-0.5">
              <NavItem to="/" end icon={<Monitor />}>
                {t('nav.desktops')}
              </NavItem>
              <NavItem to={`/activity/${current.id}`} icon={<History />}>
                {t('nav.activity')}
              </NavItem>
              {!current.personal && (
                <NavItem to={`/teams/${current.id}`} icon={<Users />}>
                  {t('nav.members')}
                </NavItem>
              )}
            </nav>

            <Button variant="ghost" size="icon" asChild>
              <a href={helpPage(lang)} aria-label={t('nav.help')} title={t('nav.help')}>
                <CircleHelp />
              </a>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t('shell.yourAccount')}
                  title={user.email}
                  className="grid size-9 shrink-0 place-items-center rounded-full bg-ink text-xs font-bold text-tally uppercase"
                >
                  {user.email.slice(0, 2)}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{user.email}</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => navigate('/account')}>
                  <CircleUser /> {t('nav.account')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => window.location.assign(helpPage(lang))}>
                  <CircleHelp /> {t('nav.help')}
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <Languages /> {t('common.language')}
                    <span className="flex-1 pl-3 text-right text-xs text-muted-foreground">{LANG_NAME[lang]}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {LANGS.map((l) => (
                      <DropdownMenuItem key={l} lang={l} onSelect={() => setLang(l)}>
                        <span className="flex-1">{LANG_NAME[l]}</span>
                        {l === lang && <Check />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={logout}>
                  <LogOut /> {t('shell.logout')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <div className="min-w-0">{children}</div>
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
