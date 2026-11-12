/**
 * Daily fleet check (Part E.6): CHECK_PHP_POLICY on every discovered server, one audited read-only
 * run per workspace. Non-compliance raises a finding and a notification.
 */
import { servers, workspaces } from '@keelson/db';
import { createRun } from '@keelson/ops';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { AppContext } from '../context';

export async function runFleetPolicyCheck(ctx: AppContext): Promise<string[]> {
  const runIds: string[] = [];
  for (const ws of await ctx.db.select().from(workspaces)) {
    const rows = await ctx.db
      .select({ id: servers.id })
      .from(servers)
      .where(and(eq(servers.workspaceId, ws.id), isNotNull(servers.lastDiscoveryAt)));
    if (rows.length === 0) continue;
    const runId = await createRun(ctx.db, ctx.registry, {
      workspaceId: ws.id,
      kind: 'workflow',
      workflow: 'fleet-check',
      title: 'Daily PHP policy check',
      createdBy: null,
      steps: rows.map((r, i) => ({
        stepKey: `php-policy-${i}`,
        operationId: 'CHECK_PHP_POLICY',
        serverId: r.id,
        input: {},
      })),
    });
    await ctx.engine.executeRun(runId);
    runIds.push(runId);
  }
  return runIds;
}
