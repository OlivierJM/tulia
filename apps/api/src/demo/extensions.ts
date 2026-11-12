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
  demoExtensions.push(seedDemoDiscoveries, seedDemoProfile, seedDemoMigration);
}

/**
 * A migration mid-run (C.2): Sekela staging → Nginx, plan approved, the target prepared, backups
 * taken and verified, and the restore run waiting for the individual RESTORE_DATABASE approval.
 */
export async function seedDemoMigration(ctx: DemoContext): Promise<void> {
  const { approvals, backups, migrations, plans, runEvents, runs, runSteps, serverProfiles } =
    await import('@keelson/db');
  const { generatePlan, latestDiscovery, approvalsNeeded } = await import('@keelson/ops');
  const { serverProfileSpecSchema } = await import('@keelson/shared');
  const sourceId = ctx.serverIds['sekela-staging-bitnami'];
  const targetId = ctx.serverIds['sekela-staging'];
  if (!sourceId || !targetId) return;
  const [profile] = await ctx.db
    .select()
    .from(serverProfiles)
    .where(eq(serverProfiles.workspaceId, ctx.workspaceId));
  const disc = await latestDiscovery(ctx.db, sourceId);
  if (!profile || !disc) return;
  const spec = serverProfileSpecSchema.parse(profile.spec);
  const { steps, reasons } = generatePlan({
    sourceName: 'sekela-staging-bitnami',
    targetName: 'sekela-staging',
    discovery: disc.data as never,
    profile: spec,
    targetExists: true,
    findingRules: ['drift.db_root_user', 'php.end_of_life', 'drift.chmod_777', 'drift.app_debug'],
    kit: 'laravel-release',
  });
  const [m] = await ctx.db
    .insert(migrations)
    .values({
      workspaceId: ctx.workspaceId,
      name: 'Sekela staging to Nginx',
      sourceServerId: sourceId,
      targetServerId: targetId,
      profileId: profile.id,
      stage: 'restore',
      status: 'running',
      createdBy: ctx.ownerId,
    })
    .returning();
  const [plan] = await ctx.db
    .insert(plans)
    .values({
      workspaceId: ctx.workspaceId,
      migrationId: m!.id,
      version: 1,
      steps,
      reasons: reasons as never,
      status: 'approval_requested',
      createdBy: ctx.ownerId,
    })
    .returning();
  const expiresAt = new Date(Date.now() + 72 * 3_600_000);
  await ctx.db.insert(approvals).values({
    workspaceId: ctx.workspaceId,
    planId: plan!.id,
    planVersion: 1,
    tier: 'additive',
    serverId: targetId,
    decision: 'approved',
    decidedBy: ctx.ownerId,
    decidedAt: new Date(Date.now() - 2 * 3_600_000),
    comment: 'Reviewed with the team.',
    expiresAt,
  });
  for (const s of approvalsNeeded(steps).individual) {
    await ctx.db.insert(approvals).values({
      workspaceId: ctx.workspaceId,
      planId: plan!.id,
      planVersion: 1,
      stepKey: s.key,
      operationId: s.operationId,
      serverId: s.server === 'source' ? sourceId : targetId,
      tier: s.tier,
      requestedBy: ctx.ownerId,
      expiresAt,
    });
  }

  // A finished "Prepare target" run and a restore run waiting for approval.
  const now = Date.now();
  const mkRun = async (
    title: string,
    workflow: string,
    stage: string,
    state: 'succeeded' | 'waiting_approval',
    waitAt?: string,
  ) => {
    const [run] = await ctx.db
      .insert(runs)
      .values({
        workspaceId: ctx.workspaceId,
        kind: 'workflow',
        title,
        workflow,
        migrationId: m!.id,
        planId: plan!.id,
        planVersion: 1,
        state,
        createdBy: ctx.ownerId,
        startedAt: new Date(now - 90 * 60_000),
        finishedAt: state === 'succeeded' ? new Date(now - 60 * 60_000) : null,
      })
      .returning();
    let waiting = false;
    for (const [i, s] of steps.filter((x) => x.stage === stage).entries()) {
      const isWait = s.key === waitAt;
      if (isWait) waiting = true;
      const status = isWait ? 'waiting_approval' : waiting ? 'pending' : 'succeeded';
      await ctx.db.insert(runSteps).values({
        workspaceId: ctx.workspaceId,
        runId: run!.id,
        position: i,
        stepKey: s.key,
        title: s.title,
        operationId: s.operationId,
        tier: s.tier,
        serverId: s.server === 'source' ? sourceId : targetId,
        status,
        attempt: status === 'succeeded' ? 1 : 0,
        idempotencyKey: `demo:${s.key}`,
        input: s.input,
        output: status === 'succeeded' ? `Simulated ${s.operationId} (demo workspace)\n` : '',
        changes: status === 'succeeded' && s.tier !== 'read' ? [`Simulated: ${s.title}`] : [],
        startedAt: status === 'succeeded' ? new Date(now - (80 - i) * 60_000) : null,
        finishedAt: status === 'succeeded' ? new Date(now - (79 - i) * 60_000) : null,
      });
    }
    await ctx.db.insert(runEvents).values({
      workspaceId: ctx.workspaceId,
      runId: run!.id,
      type: 'run.state',
      payload: { state },
    });
    return run!;
  };
  await mkRun('Prepare sekela-staging', 'prepare', 'prepare', 'succeeded');
  const restore = await mkRun(
    'Restore onto sekela-staging',
    'restore',
    'restore',
    'waiting_approval',
    'restore.restore_database',
  );
  for (const kind of ['database', 'files'] as const) {
    await ctx.db.insert(backups).values({
      workspaceId: ctx.workspaceId,
      migrationId: m!.id,
      serverId: sourceId,
      runId: restore.id,
      kind,
      manifest: { demo: true },
      checksums: {
        [kind]:
          kind === 'database'
            ? 'c1f0a7e3b9d24f6a8e5b7c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f'
            : '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b',
      },
      location: `server:${sourceId}:/var/backups/keelson/demo/${kind === 'database' ? 'database.sql.gz' : 'files.tar.gz'}`,
      sizeBytes: kind === 'database' ? 7_340_032 : 155_189_248,
      verifiedAt: new Date(now - 30 * 60_000),
    });
  }
}
