import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { authRoutes } from './auth';
import { setupRoutes } from './setup';

export interface RouteHooks {
  /** Called after the first-run wizard creates a workspace (seeds the demo when asked). */
  onWorkspaceCreated?: (workspaceId: string, demo: boolean) => Promise<void>;
}

export async function registerApiRoutes(
  api: FastifyInstance,
  ctx: AppContext,
  hooks: RouteHooks,
): Promise<void> {
  await api.register(setupRoutes(ctx, hooks));
  await api.register(authRoutes(ctx));
}
