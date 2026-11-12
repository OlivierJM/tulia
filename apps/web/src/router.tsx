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
import { Placeholder } from './pages/placeholder';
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

const placeholder = <P extends string>(path: P, title: string, description: string) =>
  createRoute({
    getParentRoute: () => appRoute,
    path,
    component: () => <Placeholder title={title} description={description} />,
  });

const fleetRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/fleet',
  validateSearch: (s: Record<string, unknown>): { q?: string; status?: string; add?: true } => ({
    q: typeof s.q === 'string' ? s.q : undefined,
    status: typeof s.status === 'string' ? s.status : undefined,
    add: s.add === true || s.add === 'true' ? true : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/fleet')),
});

const serverRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/fleet/$serverId',
  validateSearch: (s: Record<string, unknown>): { tab?: string } => ({
    tab: typeof s.tab === 'string' ? s.tab : undefined,
  }),
  component: lazyRouteComponent(() => import('./pages/server-detail')),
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
    fleetRoute,
    serverRoute,
    placeholder('/migrations', 'Migrations', 'Move apps between servers.'),
    placeholder('/approvals', 'Approvals', 'Decisions waiting for you.'),
    child('/runs', () => import('./pages/runs')),
    child('/runs/$runId', () => import('./pages/run')),
    child('/operations', () => import('./pages/operations')),
    placeholder('/policies', 'Policies', 'PHP security and drift rules.'),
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
