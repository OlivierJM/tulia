/**
 * Richer demo data built with the real analyzers, so the demo shows exactly what Keelson would find:
 * recorded Bitnami discovery for the Sekela servers (drift + PHP policy findings) and the Sekela
 * staging profile. Later phases add a migration mid-run and pending approvals.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluatePhpVersion } from '@keelson/analyzers';
import { servers } from '@keelson/db';
import { type DemoContext, demoExtensions } from '@keelson/db/seed';
import {
  persistDiscovery,
  phpPolicy,
  profileTemplate,
  recomputeServerStatus,
  runDriftScan,
  saveProfileVersion,
  syncFindings,
  validateProfile,
} from '@keelson/ops';
import { eq } from 'drizzle-orm';

function demoReport(): string {
  const candidates = [
    process.env.KEELSON_DEMO_DIR,
    join(import.meta.dirname, 'demo'),
    join(import.meta.dirname, '../../../../packages/ops/demo'),
  ].filter(Boolean) as string[];
  for (const d of candidates) {
    try {
      return readFileSync(join(d, 'bitnami-source.txt'), 'utf8');
    } catch {
      /* next */
    }
  }
  throw new Error('demo report not found');
}

export async function seedDemoDiscoveries(ctx: DemoContext): Promise<void> {
  const report = demoReport();
  for (const name of ['sekela-staging-bitnami', 'sekela-production-bitnami']) {
    const serverId = ctx.serverIds[name];
    if (!serverId) continue;
    const { discoveryId, data } = await persistDiscovery(ctx.db, {
      workspaceId: ctx.workspaceId,
      serverId,
      report,
      source: 'ssh',
      actorId: ctx.ownerId,
    });
    await runDriftScan(ctx.db, { workspaceId: ctx.workspaceId, serverId, discoveryId, data });
    // Keep the facts the demo shows (Part G.1) rather than the fixture's package versions.
    await ctx.db.update(servers).set({ phpVersion: '8.1.18' }).where(eq(servers.id, serverId));
  }
  const policy = phpPolicy();
  for (const serverId of Object.values(ctx.serverIds)) {
    const [srv] = await ctx.db.select().from(servers).where(eq(servers.id, serverId));
    if (!srv?.lastDiscoveryAt) continue;
    const v = evaluatePhpVersion(srv.phpVersion, policy);
    await ctx.db
      .update(servers)
      .set({ policyStatus: v.compliant ? 'compliant' : 'non_compliant' })
      .where(eq(servers.id, serverId));
    await syncFindings(
      ctx.db,
      { workspaceId: ctx.workspaceId, serverId, source: 'php-policy' },
      v.compliant
        ? []
        : [
            {
              rule: `php.${v.status}`,
              title: `PHP ${v.version} does not meet the security policy`,
              severity: 'critical',
              message: v.reason,
            },
          ],
    );
    await recomputeServerStatus(ctx.db, serverId);
  }
}

export async function seedDemoProfile(ctx: DemoContext): Promise<void> {
  const r = validateProfile(profileTemplate('sekela-staging'));
  if (r.ok) await saveProfileVersion(ctx.db, ctx.workspaceId, r.spec, ctx.ownerId);
}

let registered = false;
export function registerDemoExtensions(): void {
  if (registered) return;
  registered = true;
  demoExtensions.push(seedDemoDiscoveries, seedDemoProfile);
}
