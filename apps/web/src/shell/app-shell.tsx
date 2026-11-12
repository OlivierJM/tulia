import { Logo, LogoMark } from '@keelson/brand/logo';
import {
  Button,
  CommandPalette,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
} from '@keelson/ui';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import {
  Bell,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUpDown,
  LogOut,
  Monitor,
  Moon,
  Search,
  Sun,
  UserRound,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useShellData } from '../lib/shell-data';
import { type ThemeChoice, useTheme } from '../lib/theme';
import { type NavItem, primaryNav, secondaryNav } from './nav';

function useIsMac() {
  return useMemo(
    () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform),
    [],
  );
}

function SidebarLink({ item, collapsed }: { item: NavItem; collapsed: boolean }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = item.to === '/' ? pathname === '/' : pathname.startsWith(item.to);
  const link = (
    <Link
      to={item.to}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group relative flex h-9 items-center gap-3 rounded-md px-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
        active && 'bg-surface-raised text-foreground shadow-[inset_0_0_0_1px_var(--border)]',
        collapsed && 'justify-center px-0',
      )}
    >
      {active ? (
        <span
          aria-hidden="true"
          className="absolute inset-y-1.5 -left-3 w-0.5 rounded-full bg-accent"
        />
      ) : null}
      <item.icon className={cn('size-4 shrink-0', active && 'text-accent')} aria-hidden="true" />
      <span className={cn(collapsed && 'sr-only')}>{item.label}</span>
    </Link>
  );
  return collapsed ? <Tooltip content={item.label}>{link}</Tooltip> : link;
}

function ThemeMenuItems({
  theme,
  setTheme,
}: {
  theme: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
}) {
  const options: { value: ThemeChoice; label: string; icon: ReactNode }[] = [
    { value: 'system', label: 'Match system', icon: <Monitor /> },
    { value: 'light', label: 'Light', icon: <Sun /> },
    { value: 'dark', label: 'Dark', icon: <Moon /> },
  ];
  return (
    <>
      <DropdownMenuLabel className="px-2 py-1.5 text-xs text-muted-foreground">
        Theme
      </DropdownMenuLabel>
      {options.map((o) => (
        <DropdownMenuItem key={o.value} onSelect={() => setTheme(o.value)}>
          {o.icon}
          {o.label}
          {theme === o.value ? <span className="ml-auto text-xs text-accent">Active</span> : null}
        </DropdownMenuItem>
      ))}
    </>
  );
}

export function AppShell() {
  const [collapsed, setCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { theme, setTheme } = useTheme();
  const navigate = useNavigate();
  const isMac = useIsMac();
  const shell = useShellData();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const commandItems = useMemo(
    () => [
      ...[...primaryNav, ...secondaryNav].map((n) => ({
        id: `nav-${n.to}`,
        label: n.label,
        group: 'Go to',
        icon: n.icon,
        keywords: [n.description],
        onSelect: () => navigate({ to: n.to }),
      })),
      ...shell.servers.map((s) => ({
        id: `server-${s.id}`,
        label: s.name,
        group: 'Servers',
        keywords: [s.publicIp ?? '', s.region ?? ''],
        onSelect: () => navigate({ to: '/fleet/$serverId', params: { serverId: s.id } }),
      })),
      {
        id: 'theme-dark',
        label: 'Switch to dark theme',
        group: 'Preferences',
        icon: Moon,
        onSelect: () => setTheme('dark'),
      },
      {
        id: 'theme-light',
        label: 'Switch to light theme',
        group: 'Preferences',
        icon: Sun,
        onSelect: () => setTheme('light'),
      },
    ],
    [navigate, setTheme, shell.servers],
  );

  return (
    <div className="flex min-h-dvh bg-background">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface-raised focus:px-3 focus:py-2 focus:shadow-panel"
      >
        Skip to content
      </a>
      <aside
        className={cn(
          'sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-border bg-sidebar px-3 py-4 md:flex',
          collapsed ? 'w-16' : 'w-60',
        )}
      >
        <div
          className={cn(
            'flex h-8 items-center px-1.5 text-accent',
            collapsed && 'justify-center px-0',
          )}
        >
          {collapsed ? (
            <LogoMark width={22} height={22} />
          ) : (
            <Logo className="text-foreground [&_svg]:text-accent" />
          )}
        </div>
        <nav aria-label="Main navigation" className="mt-6 flex flex-1 flex-col gap-6">
          <ul className="flex flex-col gap-0.5">
            {primaryNav.map((item) => (
              <li key={item.to}>
                <SidebarLink item={item} collapsed={collapsed} />
              </li>
            ))}
          </ul>
          <ul className="flex flex-col gap-0.5">
            {secondaryNav.map((item) => (
              <li key={item.to}>
                <SidebarLink item={item} collapsed={collapsed} />
              </li>
            ))}
          </ul>
        </nav>
        <Button
          variant="ghost"
          size="sm"
          className={cn('justify-start text-muted-foreground', collapsed && 'justify-center')}
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronsRight /> : <ChevronsLeft />}
          {collapsed ? null : 'Collapse'}
        </Button>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-background/90 px-4 backdrop-blur md:px-6">
          <span className="text-accent md:hidden">
            <LogoMark width={22} height={22} />
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="gap-2 font-medium"
                aria-label="Switch workspace"
              >
                <span className="flex size-5 items-center justify-center rounded-sm bg-accent-soft text-[11px] font-semibold text-accent-soft-foreground">
                  {shell.workspaceName.charAt(0)}
                </span>
                <span className="max-w-40 truncate">{shell.workspaceName}</span>
                <ChevronsUpDown className="text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel className="px-2 py-1.5 text-xs text-muted-foreground">
                Workspaces
              </DropdownMenuLabel>
              <DropdownMenuItem>{shell.workspaceName}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="ml-auto flex h-9 w-full max-w-xs items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm text-muted-foreground hover:border-border-strong md:ml-4"
          >
            <Search className="size-4" aria-hidden="true" />
            <span className="flex-1 text-left">Search</span>
            <kbd className="hidden rounded-sm border border-border px-1.5 font-mono text-[11px] sm:inline">
              {isMac ? '⌘K' : 'Ctrl K'}
            </kbd>
          </button>

          <div className="flex items-center gap-1 md:ml-auto">
            <Button variant="ghost" size="icon" asChild>
              <Link
                to="/approvals"
                aria-label={`Notifications: ${shell.pendingApprovals} pending approvals`}
              >
                <span className="relative">
                  <Bell aria-hidden="true" />
                  {shell.pendingApprovals > 0 ? (
                    <span className="absolute -right-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full bg-accent text-[10px] font-semibold text-accent-foreground">
                      {shell.pendingApprovals}
                    </span>
                  ) : null}
                </span>
              </Link>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="User menu">
                  <UserRound aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel className="px-2 py-1.5">
                  <span className="block text-sm font-medium">{shell.userName}</span>
                  <span className="block text-xs text-muted-foreground">{shell.userEmail}</span>
                  <span className="mt-1 block text-xs capitalize text-muted-foreground">
                    Role: {shell.role}
                  </span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <ThemeMenuItems theme={theme} setTheme={setTheme} />
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => shell.signOut()}>
                  <LogOut />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <nav
          aria-label="Mobile navigation"
          className="flex gap-1 overflow-x-auto border-b border-border px-3 py-2 md:hidden"
        >
          {[...primaryNav, ...secondaryNav].map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm text-muted-foreground data-[status=active]:bg-muted data-[status=active]:text-foreground"
              activeOptions={{ exact: item.to === '/' }}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        {shell.isDemo ? (
          <p className="border-b border-border bg-accent-soft px-4 py-1.5 text-center text-xs text-accent-soft-foreground md:px-8">
            Demo workspace: servers, AWS and GitHub are simulated. Nothing here touches real
            infrastructure.
          </p>
        ) : null}
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 outline-none md:px-8 md:py-8"
        >
          <Outlet />
        </main>
      </div>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} items={commandItems} />
    </div>
  );
}
