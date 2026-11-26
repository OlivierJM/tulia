import type { QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import { setCsrfToken } from './lib/api';
import { sessionQuery, setupStatusQuery } from './lib/queries';
import { NotFound } from './pages/not-found';
import { AppShell } from './shell/app-shell';

export interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  validateSearch: (s: Record<string, unknown>): { token?: string } => ({
    token: typeof s.token === 'string' ? s.token : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/setup-wizard')),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (s: Record<string, unknown>): { next?: string } => ({
    next: typeof s.next === 'string' ? s.next : undefined,
  }),
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.ensureQueryData(setupStatusQuery);
    if (status.needsSetup) throw redirect({ to: '/setup', search: { token: undefined } });
  },
  component: lazyRouteComponent(() => import('./pages/login')),
});

/** Every product page lives under this layout; it requires a session. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery);
    if (!session) {
      const status = await context.queryClient.ensureQueryData(setupStatusQuery);
      if (status.needsSetup) throw redirect({ to: '/setup', search: { token: undefined } });
      throw redirect({
        to: '/login',
        search: { next: location.href === '/' ? undefined : location.href },
      });
    }
    setCsrfToken(session.csrfToken);
    return { session };
  },
  component: AppShell,
});

const child = <P extends string>(path: P, load: Parameters<typeof lazyRouteComponent>[0]) =>
  createRoute({ getParentRoute: () => appRoute, path, component: lazyRouteComponent(load) });

const serversRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/servers',
  validateSearch: (
    s: Record<string, unknown>,
  ): { q?: string; status?: string; policy?: string; add?: true } => ({
    q: typeof s.q === 'string' ? s.q : undefined,
    status: typeof s.status === 'string' ? s.status : undefined,
    policy: typeof s.policy === 'string' ? s.policy : undefined,
    add: s.add === true || s.add === 'true' ? true : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/servers')),
});

// /fleet was the old name of Servers; keep links and bookmarks working.
const legacyFleetRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/fleet',
  beforeLoad: () => {
    throw redirect({ to: '/servers', search: { q: undefined, status: undefined, add: undefined } });
  },
});
const legacyFindingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/findings',
  validateSearch: (s: Record<string, unknown>): { severity?: string } => ({
    severity: typeof s.severity === 'string' ? s.severity : undefined,
  }),
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/issues', search: { severity: search.severity } });
  },
});
const legacyFleetServerRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/fleet/$serverId',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/servers/$serverId', params, search: { tab: undefined } });
  },
});

const serverRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/servers/$serverId',
  validateSearch: (s: Record<string, unknown>): { tab?: string } => ({
    tab: typeof s.tab === 'string' ? s.tab : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/server-detail')),
});

const issuesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/issues',
  validateSearch: (s: Record<string, unknown>): { severity?: string } => ({
    severity: typeof s.severity === 'string' ? s.severity : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/issues')),
});

const approvalsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/approvals',
  validateSearch: (s: Record<string, unknown>): { migration?: string } => ({
    migration: typeof s.migration === 'string' ? s.migration : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/approvals')),
});

const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings',
  validateSearch: (s: Record<string, unknown>): { tab?: string } => ({
    tab: typeof s.tab === 'string' ? s.tab : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/settings/settings')),
});

const routeTree = rootRoute.addChildren([
  setupRoute,
  loginRoute,
  appRoute.addChildren([
    child('/', () => import('./pages/overview')),
    serversRoute,
    legacyFleetRoute,
    legacyFleetServerRoute,
    serverRoute,
    issuesRoute,
    legacyFindingsRoute,
    child('/migrations', () => import('./pages/migrations')),
    child('/migrations/new', () => import('./pages/migration-new')),
    child('/migrations/$migrationId', () => import('./pages/migration')),
    approvalsRoute,
    child('/runs', () => import('./pages/runs')),
    child('/runs/$runId', () => import('./pages/run')),
    child('/operations', () => import('./pages/operations')),
    child('/policies', () => import('./pages/policies')),
    child('/audit', () => import('./pages/audit')),
    settingsRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
