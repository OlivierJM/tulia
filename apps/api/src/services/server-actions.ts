/**
 * Server actions: work on one server outside any migration (PHP versions, database backups). Each
 * request is a small plan on that server with the same approval rules as a migration plan (an additive step
 * needs one approval, a destructive step its own with the server name typed, never the requester's
 * own), and a run that waits for the approval, then does the work (a PHP change also
 * rescans the server).
 */

import { evaluatePhpVersion } from '@tulia/analyzers';
import { approvals, backups, plans, runSteps, runs, servers, workspaces } from '@tulia/db';
import { createRun, latestDiscovery, phpPolicy } from '@tulia/ops';
import { type DiscoveryData, operationMeta, type PlanStep } from '@tulia/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { AuthState } from '../auth/plugin';
import type { AppContext } from '../context';
import { conflict, notFound } from '../errors';
import { discoveryStepSpecs } from '../routes/discovery';
import { getServer } from '../routes/servers';
import { type Actor, audit } from './audit';

export type PhpAction = { action: 'set_default' | 'remove'; version: string };

const ACTIVE = ['queued', 'running', 'waiting_approval'] as const;

const branchOf = (v: string | null | undefined) =>
  v ? (/^(\d+\.\d+)/.exec(v)?.[1] ?? null) : null;

/** The server action waiting or running on a server; one at a time, whatever it does. */
export async function pendingServerAction(ctx: AppContext, serverId: string) {
  const [active] = await ctx.db
    .select({ id: runs.id, state: runs.state, title: runs.title, planId: runs.planId })
    .from(runs)
    .innerJoin(plans, eq(plans.id, runs.planId))
    .where(and(eq(plans.serverId, serverId), inArray(runs.state, [...ACTIVE])))
    .orderBy(desc(runs.createdAt))
    .limit(1);
  const [waiting] = active?.planId
    ? await ctx.db
        .select({ id: approvals.id })
        .from(approvals)
        .where(and(eq(approvals.planId, active.planId), eq(approvals.decision, 'pending')))
        .limit(1)
    : [];
  return active ? { ...active, awaitingApproval: Boolean(waiting) } : null;
}

/** What the latest scan says about PHP on a server, for the PHP versions card. */
export async function phpState(ctx: AppContext, workspaceId: string, serverId: string) {
  const server = await getServer(ctx, workspaceId, serverId);
  const disc = await latestDiscovery(ctx.db, server.id);
  const d = disc?.data as DiscoveryData | undefined;
  const cliVersion = d?.php.version ?? null;
  const cliBranch = branchOf(cliVersion);
  const fastcgi = d?.web.fastcgiPass ?? [];
  const running = (d?.php.fpm.processes ?? []).map((p) => p.command).join('\n');
  const policy = phpPolicy();
  const laravelVersion = d?.app?.laravelVersion ?? null;
  const branches = [
    ...new Set([...(d?.php.installedVersions ?? []), ...(cliBranch ? [cliBranch] : [])]),
  ]
    .sort()
    .map((branch) => {
      const verdict = evaluatePhpVersion(branch === cliBranch ? cliVersion : `${branch}.0`, policy);
      return {
        branch,
        isDefault: branch === cliBranch,
        servesSite: fastcgi.some((f) => f.includes(`php${branch}-fpm`)),
        fpmRunning: running.includes(`/etc/php/${branch}/`) || running.includes(`php-fpm${branch}`),
        allowed: policy.allowedBranches.some((b) => b.branch === branch),
        policyReason: verdict.reason,
      };
    });
  return {
    scannedAt: disc?.createdAt.toISOString() ?? null,
    cliVersion,
    laravelVersion,
    branches,
    pending: await pendingServerAction(ctx, server.id),
  };
}

export async function requestPhpAction(
  ctx: AppContext,
  auth: AuthState,
  actor: Actor,
  serverId: string,
  req: PhpAction,
) {
  const server = await getServer(ctx, auth.workspaceId, serverId);
  if (!server.hostKeyPinnedAt)
    throw conflict(`Confirm the identity of ${server.name} (its host key) first.`);
  const state = await phpState(ctx, auth.workspaceId, server.id);
  if (!state.scannedAt) throw conflict(`Scan ${server.name} first.`);
  if (state.pending)
    throw conflict(`${server.name} already has an action in progress: ${state.pending.title}.`);
  const b = state.branches.find((x) => x.branch === req.version);
  if (req.action === 'set_default') {
    if (!b) throw conflict(`PHP ${req.version} is not installed on ${server.name}.`);
    if (!b.allowed)
      throw conflict(
        `PHP ${req.version} is not allowed by the PHP policy, so it cannot be made the default.`,
      );
  } else {
    if (b?.isDefault)
      throw conflict(
        `PHP ${req.version} is what the php command runs on ${server.name}. Make another version the default first.`,
      );
    if (b?.servesSite)
      throw conflict(
        `nginx on ${server.name} sends requests to PHP ${req.version}. Point the site at another PHP-FPM first.`,
      );
  }

  const operationId = req.action === 'set_default' ? 'SET_PHP_DEFAULT' : 'REMOVE_PHP_BRANCH';
  const meta = operationMeta[operationId]!;
  const title =
    req.action === 'set_default'
      ? `Make PHP ${req.version} the default on ${server.name}`
      : `Remove PHP ${req.version} from ${server.name}`;
  const step: PlanStep = {
    key: 'php',
    stage: 'server',
    operationId,
    title,
    tier: meta.tier,
    server: 'target',
    input: { version: req.version },
    why:
      req.action === 'set_default'
        ? `The php command on ${server.name} runs ${state.cliVersion ?? 'an unknown version'}; artisan, the scheduler and Composer use it.`
        : `PHP ${req.version} is installed on ${server.name} but nothing should use it.`,
    resolves: [],
  };

  return createServerAction(ctx, auth, actor, server, {
    title,
    steps: [step],
    rescan: true,
    audit: { operationId, version: req.version },
    body: `${actor.label} asked to ${req.action === 'set_default' ? 'make' : 'remove'} PHP ${req.version}${req.action === 'set_default' ? ' the default' : ''} on ${server.name}.`,
  });
}

/** Creates the plan, its approval and the waiting run. The first step decides which approval it needs. */
async function createServerAction(
  ctx: AppContext,
  auth: AuthState,
  actor: Actor,
  server: typeof servers.$inferSelect,
  action: {
    title: string;
    steps: [PlanStep, ...PlanStep[]];
    rescan: boolean;
    audit: Record<string, unknown>;
    body: string;
  },
) {
  const [first] = action.steps;
  const [prev] = await ctx.db
    .select({ version: plans.version })
    .from(plans)
    .where(eq(plans.serverId, server.id))
    .orderBy(desc(plans.version))
    .limit(1);
  const [plan] = await ctx.db
    .insert(plans)
    .values({
      workspaceId: auth.workspaceId,
      serverId: server.id,
      version: (prev?.version ?? 0) + 1,
      steps: action.steps,
      status: 'approval_requested',
      createdBy: actor.id,
    })
    .returning();
  const [ws] = await ctx.db.select().from(workspaces).where(eq(workspaces.id, auth.workspaceId));
  const expiresAt = new Date(Date.now() + (ws?.settings.approvalTtlHours ?? 72) * 3_600_000);
  await ctx.db.insert(approvals).values({
    workspaceId: auth.workspaceId,
    planId: plan!.id,
    planVersion: plan!.version,
    stepKey: first.tier === 'additive' ? null : first.key,
    operationId: first.tier === 'additive' ? null : first.operationId,
    serverId: server.id,
    tier: first.tier,
    requestedBy: auth.userId,
    expiresAt,
  });
  const runId = await createRun(ctx.db, ctx.registry, {
    workspaceId: auth.workspaceId,
    kind: 'workflow',
    workflow: 'server_action',
    title: action.title,
    createdBy: actor.id,
    planId: plan!.id,
    planVersion: plan!.version,
    steps: [
      ...action.steps.map((s) => ({
        stepKey: s.key,
        title: s.title,
        operationId: s.operationId,
        role: 'target' as const,
        serverId: server.id,
        input: s.input,
      })),
      ...(action.rescan ? await discoveryStepSpecs(ctx, server) : []),
    ],
  });
  await audit(
    ctx.db,
    auth.workspaceId,
    actor,
    'server_action.requested',
    { type: 'server', id: server.id },
    { ...action.audit, planId: plan!.id, runId },
  );
  await ctx.integrations.notify(auth.workspaceId, {
    event: 'approval.requested',
    title: `Approval requested: ${action.title}`,
    body: action.body,
    link: '/approvals',
    severity: 'warning',
  });
  // The run waits for the approval and continues on its own once it is given.
  await ctx.runner.enqueue(runId);
  return { planId: plan!.id, runId };
}

/** The database a server backup would dump, or why one cannot be made. */
async function backupSource(ctx: AppContext, server: typeof servers.$inferSelect) {
  const disc = await latestDiscovery(ctx.db, server.id);
  const d = disc?.data as DiscoveryData | undefined;
  const database = d?.database.database ?? null;
  const host = d?.database.host ?? null;
  let unavailable: string | null = null;
  if (!server.hostKeyPinnedAt)
    unavailable = `Confirm the identity of ${server.name} (its host key) first.`;
  else if (!d) unavailable = `Scan ${server.name} first.`;
  else if (!database || !d.app.envFile)
    unavailable = `The latest scan of ${server.name} did not find an app database and its .env.`;
  else if (d.database.connection && !['mysql', 'mariadb'].includes(d.database.connection))
    unavailable = `Only MySQL and MariaDB databases can be backed up; this app uses ${d.database.connection}.`;
  else if (host && !['localhost', '127.0.0.1', '::1'].includes(host))
    unavailable = `The app's database is on ${host}, not on ${server.name}. Only a database on the server itself can be backed up.`;
  return {
    database,
    envFile: d?.app.envFile ?? null,
    sizeMb: d?.database.appSchemaMb,
    unavailable,
  };
}

/** The Backups card: what would be backed up, what is in progress, and the dumps so far. */
export async function databaseBackupState(ctx: AppContext, workspaceId: string, serverId: string) {
  const server = await getServer(ctx, workspaceId, serverId);
  const source = await backupSource(ctx, server);
  const rows = await ctx.db
    .select()
    .from(backups)
    .where(
      and(
        eq(backups.workspaceId, workspaceId),
        eq(backups.serverId, server.id),
        eq(backups.kind, 'database'),
      ),
    )
    .orderBy(desc(backups.createdAt))
    .limit(50);
  const [last] = await ctx.db
    .select({ id: runs.id, state: runs.state })
    .from(runs)
    .innerJoin(runSteps, eq(runSteps.runId, runs.id))
    .where(
      and(
        eq(runs.workspaceId, workspaceId),
        eq(runs.workflow, 'server_action'),
        eq(runSteps.serverId, server.id),
        eq(runSteps.operationId, 'BACKUP_DATABASE'),
      ),
    )
    .orderBy(desc(runs.createdAt))
    .limit(1);
  return {
    database: source.database,
    unavailable: source.unavailable,
    pending: await pendingServerAction(ctx, server.id),
    failedRunId: last?.state === 'failed' ? last.id : null,
    items: rows.map((b) => ({
      id: b.id,
      database: (b.manifest.database as string | undefined) ?? null,
      sizeBytes: b.sizeBytes,
      path: Object.keys(b.checksums)[0] ?? null,
      sha256: Object.values(b.checksums)[0] ?? null,
      verifiedAt: b.verifiedAt?.toISOString() ?? null,
      migrationId: b.migrationId,
      runId: b.runId,
      createdAt: b.createdAt.toISOString(),
    })),
  };
}

export async function requestDatabaseBackup(
  ctx: AppContext,
  auth: AuthState,
  actor: Actor,
  serverId: string,
) {
  const server = await getServer(ctx, auth.workspaceId, serverId);
  const { database, envFile, sizeMb, unavailable } = await backupSource(ctx, server);
  if (unavailable) throw conflict(unavailable);
  const pending = await pendingServerAction(ctx, server.id);
  if (pending)
    throw conflict(`${server.name} already has an action in progress: ${pending.title}.`);
  const title = `Back up ${database} on ${server.name}`;
  return createServerAction(ctx, auth, actor, server, {
    title,
    steps: [
      {
        key: 'backup',
        stage: 'server',
        operationId: 'BACKUP_DATABASE',
        title,
        tier: operationMeta.BACKUP_DATABASE!.tier,
        server: 'target',
        input: { database, envFile, checkSpace: true },
        why: `Consistent dump of ${database} (${sizeMb ?? '?'} MB), kept on ${server.name}. The database is only read.`,
        resolves: [],
      },
      {
        key: 'verify',
        stage: 'server',
        operationId: 'VERIFY_BACKUP',
        title: 'Verify the backup',
        tier: operationMeta.VERIFY_BACKUP!.tier,
        server: 'target',
        input: { envFile },
        why: 'Checks the SHA-256 and restores the dump into a scratch database, dropped afterwards.',
        resolves: [],
      },
    ],
    rescan: false,
    audit: { operationId: 'BACKUP_DATABASE', database },
    body: `${actor.label} asked to back up the ${database} database on ${server.name}.`,
  });
}

const BACKUP_PATH = /^\/var\/backups\/tulia\/[A-Za-z0-9._/-]+\.sql\.gz$/;

/** Opens a verified dump for download. It holds the whole database, so each download is audited. */
export async function openDatabaseBackup(
  ctx: AppContext,
  workspaceId: string,
  actor: Actor,
  backupId: string,
) {
  const [b] = await ctx.db
    .select()
    .from(backups)
    .where(
      and(
        eq(backups.id, backupId),
        eq(backups.workspaceId, workspaceId),
        eq(backups.kind, 'database'),
      ),
    );
  if (!b) throw notFound('Backup');
  if (!b.verifiedAt) throw conflict('This backup is not verified, so it cannot be downloaded.');
  if (!b.serverId) throw conflict('The server that holds this backup is no longer registered.');
  const server = await getServer(ctx, workspaceId, b.serverId);
  const [path, sha256] = Object.entries(b.checksums)[0] ?? [];
  if (!path || !sha256 || !BACKUP_PATH.test(path) || path.includes('..'))
    throw conflict('This backup is not in the Tulia backup folder, so it cannot be downloaded.');
  const file = await ctx.engine.findBackup(server, { path, sha256 });
  if (!file)
    throw conflict(
      `The backup file on ${server.name} is missing or no longer matches its checksum.`,
    );
  const database = (b.manifest.database as string | undefined) ?? 'database';
  await audit(
    ctx.db,
    workspaceId,
    actor,
    'backup.downloaded',
    { type: 'backup', id: b.id },
    { serverId: server.id, database, sha256, bytes: b.sizeBytes },
  );
  const at = b.createdAt.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const safe = (x: string) => x.replace(/[^A-Za-z0-9._-]/g, '_');
  // Opened last, so nothing can fail between opening the stream and sending it.
  return {
    bytes: file.bytes,
    stream: await file.open(),
    filename: `${safe(server.name)}-${safe(database)}-${at}.sql.gz`,
  };
}

/** Server-plan approvals name the server itself; nothing else blocks them. */
export async function serverOfPlan(ctx: AppContext, plan: typeof plans.$inferSelect) {
  if (!plan.serverId) return null;
  const [srv] = await ctx.db.select().from(servers).where(eq(servers.id, plan.serverId));
  return srv ?? null;
}
