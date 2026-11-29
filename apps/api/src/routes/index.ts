import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { advisorRoutes } from './advisor';
import { auditRoutes } from './audit';
import { authRoutes } from './auth';
import { connectionRoutes } from './connections';
import { databaseBackupRoutes } from './database-backups';
import { discoveryRoutes } from './discovery';
import { kitRoutes } from './kit';
import { memberRoutes } from './members';
import { migrationRoutes } from './migrations';
import { operationRoutes } from './operations';
import { overviewRoutes } from './overview';
import { phpRoutes } from './php';
import { policyRoutes } from './policies';
import { profileRoutes } from './profiles';
import { runRoutes } from './runs';
import { secretRoutes } from './secrets';
import { serverRoutes } from './servers';
import { setupRoutes } from './setup';
import { sshKeyRoutes } from './ssh-keys';
import { systemRoutes } from './system';
import { workspaceRoutes } from './workspace';

export interface RouteHooks {
  /** Called after the first-run wizard creates a workspace (seeds the demo when asked). */
  onWorkspaceCreated?: (workspaceId: string, ownerId: string, demo: boolean) => Promise<void>;
}

export async function registerApiRoutes(
  api: FastifyInstance,
  ctx: AppContext,
  hooks: RouteHooks,
): Promise<void> {
  await api.register(setupRoutes(ctx, hooks));
  await api.register(authRoutes(ctx));
  await api.register(serverRoutes(ctx));
  await api.register(sshKeyRoutes(ctx));
  await api.register(memberRoutes(ctx));
  await api.register(secretRoutes(ctx));
  await api.register(auditRoutes(ctx));
  await api.register(connectionRoutes(ctx));
  await api.register(systemRoutes(ctx));
  await api.register(workspaceRoutes(ctx));
  await api.register(runRoutes(ctx));
  await api.register(discoveryRoutes(ctx));
  await api.register(phpRoutes(ctx));
  await api.register(databaseBackupRoutes(ctx));
  await api.register(operationRoutes(ctx));
  await api.register(profileRoutes(ctx));
  await api.register(migrationRoutes(ctx));
  await api.register(policyRoutes(ctx));
  await api.register(kitRoutes(ctx));
  await api.register(overviewRoutes(ctx));
  await api.register(advisorRoutes(ctx));
}
