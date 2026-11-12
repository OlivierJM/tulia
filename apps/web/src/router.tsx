import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from '@tanstack/react-router';
import { Placeholder } from './pages/placeholder';
import { AppShell } from './shell/app-shell';

const rootRoute = createRootRoute({ component: AppShell });

const page = <P extends string>(path: P, title: string, description: string) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: () => <Placeholder title={title} description={description} />,
  });

const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: lazyRouteComponent(() => import('./pages/overview')),
});

const routeTree = rootRoute.addChildren([
  overviewRoute,
  page('/fleet', 'Fleet', 'Every registered server.'),
  page('/fleet/$serverId', 'Server', 'Server detail.'),
  page('/migrations', 'Migrations', 'Move apps between servers.'),
  page('/approvals', 'Approvals', 'Decisions waiting for you.'),
  page('/runs', 'Runs', 'Operation and plan runs.'),
  page('/operations', 'Operations', 'What Keelson can do on a server.'),
  page('/policies', 'Policies', 'PHP security and drift rules.'),
  page('/audit', 'Audit log', 'Every action, who and when.'),
  page('/settings', 'Settings', 'Workspace, members and connections.'),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
