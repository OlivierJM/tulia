/**
 * Runs a stage of an approved plan as one workflow run (Set up new server, Restore, Test deploys, Go live,
 * Monitor). Stages run in order; each needs the previous one to have succeeded on the same plan version.
 */
import { approvals, backups, migrations, rehearsals, runSteps, runs, servers } from '@tulia/db';
import { type ComparisonReport, createRun, type StepSpec } from '@tulia/ops';
import type { PlanStep, Stage } from '@tulia/shared';
import { stageLabels } from '@tulia/shared';
import { and, desc, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import type { AppContext } from '../context';
import { ApiError, conflict } from '../errors';
import { type Actor, audit } from './audit';
import { currentPlan, loadMigration } from './plans';

export const runnableStages = ['prepare', 'restore', 'rehearse', 'cutover', 'monitor'] as const;
export type RunnableStage = (typeof runnableStages)[number];

const previous: Record<RunnableStage, RunnableStage | null> = {
  prepare: null,
  restore: 'prepare',
  rehearse: 'restore',
  cutover: 'rehearse',
  monitor: 'cutover',
};

/** Go-live unlocks after two successful test deploys on the current plan version (Part F 7.3). */
export const REQUIRED_REHEARSALS = 2;

export async function passedRehearsals(ctx: AppContext, migrationId: string, planVersion: number) {
  const rows = await ctx.db
    .select()
    .from(rehearsals)
    .where(
      and(
        eq(rehearsals.migrationId, migrationId),
        eq(rehearsals.planVersion, planVersion),
        eq(rehearsals.status, 'passed'),
      ),
    );
  return rows.length;
}

export interface PreflightItem {
  key: string;
  label: string;
  ok: boolean;
  /** Shown as a recommendation; it does not block go-live. */
  optional?: boolean;
  detail: string;
}

async function liveApproval(ctx: AppContext, planId: string, stepKey: string) {
  const [a] = await ctx.db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.planId, planId),
        eq(approvals.stepKey, stepKey),
        eq(approvals.decision, 'approved'),
        isNull(approvals.invalidatedAt),
        isNull(approvals.consumedAt),
        gt(approvals.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return a ?? null;
}

/** The stored server comparison, if any (issue 7). */
export function comparisonOf(m: typeof migrations.$inferSelect): ComparisonReport | null {
  return (m.draft.serverComparison as ComparisonReport | undefined) ?? null;
}

/** The stored comparison with the plan version of the run that produced it (null if unknown). */
export async function comparisonWithVersion(ctx: AppContext, m: typeof migrations.$inferSelect) {
  const report = comparisonOf(m);
  if (!report) return null;
  const [run] = report.runId
    ? await ctx.db.select().from(runs).where(eq(runs.id, report.runId))
    : [];
  return { ...report, planVersion: run?.planVersion ?? null };
}

/**
 * Readiness item for the server comparison, for plans that include COMPARE_SERVERS: a report from
 * this plan version with no blocking differences, or with its differences accepted by an approver.
 */
async function comparisonItem(
  ctx: AppContext,
  m: typeof migrations.$inferSelect,
  plan: { id: string; version: number; steps?: unknown },
): Promise<PreflightItem | null> {
  const steps = (plan.steps ?? (await currentPlan(ctx, m.id))?.steps ?? []) as PlanStep[];
  if (!steps.some((s) => s.operationId === 'COMPARE_SERVERS')) return null;
  const label = 'Old and new servers compared';
  const report = comparisonOf(m);
  const [run] = report?.runId
    ? await ctx.db.select().from(runs).where(eq(runs.id, report.runId))
    : [];
  if (!report || run?.planVersion !== plan.version)
    return {
      key: 'compare',
      label,
      ok: false,
      detail: `Run the Test deploys stage on plan version ${plan.version}; it ends with the comparison.`,
    };
  if (report.blocking === 0)
    return {
      key: 'compare',
      label,
      ok: true,
      detail: `${report.checked.paths} pages, ${report.checked.tables} tables and ${report.checked.envKeys} .env keys checked; ${report.differences.length} differences within the thresholds.`,
    };
  if (report.accepted)
    return {
      key: 'compare',
      label,
      ok: true,
      detail: `${report.blocking} blocking differences accepted by ${report.accepted.name}.`,
    };
  return {
    key: 'compare',
    label,
    ok: false,
    detail: `${report.blocking} differences above the thresholds. Fix them and run Test deploys again (two deploys, then the comparison), or an approver accepts them.`,
  };
}

/** The go-live readiness checklist (Part G.9): every item must be green before go-live starts. */
export async function cutoverPreflight(
  ctx: AppContext,
  m: typeof migrations.$inferSelect,
  plan: { id: string; version: number; steps?: unknown },
): Promise<PreflightItem[]> {
  const n = await passedRehearsals(ctx, m.id, plan.version);
  const [target] = m.targetServerId
    ? await ctx.db.select().from(servers).where(eq(servers.id, m.targetServerId))
    : [];
  const [backup] = await ctx.db
    .select()
    .from(backups)
    .where(and(eq(backups.migrationId, m.id), eq(backups.kind, 'database')))
    .orderBy(desc(backups.createdAt))
    .limit(1);
  const [health] = target
    ? await ctx.db
        .select()
        .from(runSteps)
        .where(
          and(
            eq(runSteps.operationId, 'HEALTH_CHECK'),
            eq(runSteps.serverId, target.id),
            isNotNull(runSteps.finishedAt),
          ),
        )
        .orderBy(desc(runSteps.finishedAt))
        .limit(1)
    : [];
  const cutover = await liveApproval(ctx, plan.id, 'cutover');
  const finalRestore = await liveApproval(ctx, plan.id, 'cutover.restore_database');
  const rollback = await liveApproval(ctx, plan.id, 'rollback');
  const channels = await ctx.integrations.notificationChannels(m.workspaceId);
  const compare = await comparisonItem(ctx, m, plan);
  return [
    {
      key: 'rehearsals',
      label: 'Two test deploys passed',
      ok: n >= REQUIRED_REHEARSALS,
      detail: `${n} of ${REQUIRED_REHEARSALS} on plan version ${plan.version}.`,
    },
    {
      key: 'php_policy',
      label: 'PHP policy passes on the new server',
      ok: target?.policyStatus === 'compliant',
      detail: target
        ? `${target.name}: PHP ${target.phpVersion ?? 'unknown'}, ${target.policyStatus.replace('_', ' ')}.`
        : 'There is no target server yet.',
    },
    {
      key: 'backup',
      label: 'Backup verified',
      ok: Boolean(backup?.verifiedAt),
      detail: backup
        ? backup.verifiedAt
          ? 'The latest database backup was verified.'
          : 'The latest database backup is not verified.'
        : 'There is no database backup yet.',
    },
    {
      key: 'health',
      label: 'New server health check green',
      ok: health?.status === 'succeeded',
      detail: health
        ? health.status === 'succeeded'
          ? 'The last health check on the new server passed.'
          : 'The last health check on the new server did not pass.'
        : 'No health check has run on the new server.',
    },
    ...(compare ? [compare] : []),
    {
      key: 'cutover_approved',
      label: 'Go-live approved',
      ok: Boolean(cutover && finalRestore),
      detail:
        cutover && finalRestore
          ? 'The go-live and the final database restore are approved.'
          : 'Approve the go-live and the final database restore in Approvals.',
    },
    {
      key: 'rollback_approved',
      label: 'Rollback approved',
      ok: Boolean(rollback),
      detail: rollback
        ? 'Roll back can start at once if needed.'
        : 'Approve the rollback before going live, so it can start at once.',
    },
    {
      key: 'notify',
      label: 'The team is notified',
      ok: channels.length > 0,
      // Recommended, not required: go-live can start without a Slack or email channel.
      optional: true,
      detail: channels.length
        ? `Go-live start and finish go to ${channels.join(' and ')}.`
        : 'Optional: connect Slack or configure email in Settings so the team hears about the go-live.',
    },
  ];
}

/** Extra gates a stage needs. */
export const stageGates: Partial<
  Record<
    RunnableStage,
    (
      ctx: AppContext,
      m: typeof migrations.$inferSelect,
      plan: { id: string; version: number; steps?: unknown },
    ) => Promise<string | null>
  >
> = {
  cutover: async (ctx, m, plan) => {
    const n = await passedRehearsals(ctx, m.id, plan.version);
    if (n < REQUIRED_REHEARSALS)
      return `Go-live unlocks after ${REQUIRED_REHEARSALS} successful test deploys on plan version ${plan.version}; ${n} so far.`;
    const red = (await cutoverPreflight(ctx, m, plan)).filter((i) => !i.ok && !i.optional);
    return red.length
      ? `Not ready to go live: ${red.map((i) => `${i.label} (${i.detail})`).join('; ')}`
      : null;
  },
};

export async function latestStageRun(
  ctx: AppContext,
  migrationId: string,
  stage: string,
  planVersion?: number,
) {
  const where = [eq(runs.migrationId, migrationId), eq(runs.workflow, stage)];
  if (planVersion !== undefined) where.push(eq(runs.planVersion, planVersion));
  const [r] = await ctx.db
    .select()
    .from(runs)
    .where(and(...where))
    .orderBy(desc(runs.createdAt))
    .limit(1);
  return r ?? null;
}

export async function startStage(
  ctx: AppContext,
  workspaceId: string,
  migrationId: string,
  stage: RunnableStage,
  actor: Actor,
  opts: { confirm?: string | undefined } = {},
) {
  const m = await loadMigration(ctx, workspaceId, migrationId);
  if (m.signedOffAt) throw conflict('This migration is signed off.');
  const plan = await currentPlan(ctx, m.id);
  if (!plan) throw conflict('Generate and approve a plan first.');
  const steps = (plan.steps as PlanStep[]).filter((s) => s.stage === stage);
  if (steps.length === 0) throw conflict(`The plan has no ${stageLabels[stage as Stage]} steps.`);

  if (steps.some((s) => s.tier === 'additive')) {
    const [a] = await ctx.db
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.planId, plan.id),
          isNull(approvals.stepKey),
          eq(approvals.decision, 'approved'),
          isNull(approvals.invalidatedAt),
        ),
      );
    if (!a) throw conflict(`Plan version ${plan.version} is not approved yet.`);
  }
  const gate = stageGates[stage];
  if (gate) {
    const why = await gate(ctx, m, plan);
    if (why) throw conflict(why);
  }
  const prev = previous[stage];
  if (prev) {
    const prevRun = await latestStageRun(ctx, m.id, prev, plan.version);
    if (prevRun?.state !== 'succeeded')
      throw conflict(
        `${stageLabels[prev as Stage]} must succeed on plan version ${plan.version} before ${stageLabels[stage as Stage]}.`,
      );
  }
  const missing = [
    ...new Set(steps.map((s) => s.operationId).filter((op) => !ctx.registry.has(op))),
  ];
  if (missing.length)
    throw new ApiError(
      409,
      'not_available',
      `This version of Tulia cannot run ${missing.join(', ')} yet.`,
    );
  const running = await latestStageRun(ctx, m.id, stage, plan.version);
  if (running && ['queued', 'running', 'waiting_approval'].includes(running.state))
    throw conflict(`${stageLabels[stage as Stage]} is already running.`);
  if (stage === 'cutover') {
    const [target] = m.targetServerId
      ? await ctx.db.select().from(servers).where(eq(servers.id, m.targetServerId))
      : [];
    if (!target || (opts.confirm ?? '').trim() !== target.name)
      throw new ApiError(
        400,
        'confirmation_mismatch',
        `Type the new server's name "${target?.name ?? ''}" to start the go-live.`,
      );
    const rolledBack = await latestStageRun(ctx, m.id, 'rollback', plan.version);
    if (rolledBack && ['queued', 'running', 'waiting_approval'].includes(rolledBack.state))
      throw conflict('A rollback is running.');
  }

  const specs: StepSpec[] = steps.map((s) => ({
    stepKey: s.key,
    title: s.title,
    operationId: s.operationId,
    role: s.server,
    serverId:
      s.server === 'source' ? m.sourceServerId : s.server === 'target' ? m.targetServerId : null,
    input: s.input,
  }));
  const runId = await createRun(ctx.db, ctx.registry, {
    workspaceId,
    kind: 'workflow',
    workflow: stage,
    title: `${stageLabels[stage as Stage]}: ${m.name}`,
    steps: specs,
    createdBy: actor.id,
    migrationId: m.id,
    planId: plan.id,
    planVersion: plan.version,
  });
  await ctx.db.update(migrations).set({ stage, status: 'running' }).where(eq(migrations.id, m.id));
  await audit(
    ctx.db,
    workspaceId,
    actor,
    'stage.started',
    { type: 'migration', id: m.id },
    { stage, runId, planVersion: plan.version },
  );
  await ctx.runner.enqueue(runId);
  if (stage === 'cutover')
    await ctx.integrations.notify(workspaceId, {
      event: 'cutover.started',
      title: `Go-live started: ${m.name}`,
      body: `${actor.label} started the go-live. Roll back is available on the migration page.`,
      link: `/migrations/${m.id}`,
      severity: 'warning',
    });
  return runId;
}

const ACTIVE = ['queued', 'running', 'waiting_approval'];

/**
 * Starts the approved rollback workflow (G.9). A go-live still in progress is cancelled first; if a
 * step is mid-flight, the caller tries again once it stops.
 */
export async function startRollback(
  ctx: AppContext,
  workspaceId: string,
  migrationId: string,
  actor: Actor,
  confirm: string,
) {
  const m = await loadMigration(ctx, workspaceId, migrationId);
  if (m.signedOffAt) throw conflict('This migration is signed off; the old server may be gone.');
  const plan = await currentPlan(ctx, m.id);
  if (!plan) throw conflict('There is no plan.');
  const [source] = m.sourceServerId
    ? await ctx.db.select().from(servers).where(eq(servers.id, m.sourceServerId))
    : [];
  if (!source || confirm.trim() !== source.name)
    throw new ApiError(
      400,
      'confirmation_mismatch',
      `Type the old server's name "${source?.name ?? ''}" to roll back.`,
    );
  const steps = (plan.steps as PlanStep[]).filter((s) => s.stage === 'rollback');
  if (steps.length === 0) throw conflict('This plan has no rollback steps.');
  const cut = await latestStageRun(ctx, m.id, 'cutover', plan.version);
  if (!cut)
    throw conflict(
      `Nothing to roll back: go-live has not started on plan version ${plan.version}.`,
    );
  const prev = await latestStageRun(ctx, m.id, 'rollback', plan.version);
  if (prev && ACTIVE.includes(prev.state)) throw conflict('A rollback is already running.');
  if (prev && prev.createdAt > cut.createdAt && prev.state === 'succeeded')
    throw conflict('Already rolled back. Go live again from the Go live stage.');
  if (ACTIVE.includes(cut.state)) {
    await ctx.engine.cancel(cut.id);
    if (cut.state !== 'running') {
      await ctx.db
        .update(runs)
        .set({ state: 'cancelled', finishedAt: new Date(), error: 'Cancelled by a rollback.' })
        .where(eq(runs.id, cut.id));
      await ctx.engine.event(workspaceId, cut.id, 'run.state', { state: 'cancelled' });
    } else {
      for (let i = 0; i < 30; i++) {
        const [r] = await ctx.db.select().from(runs).where(eq(runs.id, cut.id));
        if (r && !ACTIVE.includes(r.state)) break;
        if (i === 29)
          throw conflict(
            'Go-live is stopping after its current step. Press Roll back again in a moment.',
          );
        await new Promise((res) => setTimeout(res, 1000));
      }
    }
  }
  const runId = await createRun(ctx.db, ctx.registry, {
    workspaceId,
    kind: 'workflow',
    workflow: 'rollback',
    title: `Roll back: ${m.name}`,
    steps: steps.map((s) => ({
      stepKey: s.key,
      title: s.title,
      operationId: s.operationId,
      role: s.server,
      serverId:
        s.server === 'source' ? m.sourceServerId : s.server === 'target' ? m.targetServerId : null,
      input: s.input,
    })),
    createdBy: actor.id,
    migrationId: m.id,
    planId: plan.id,
    planVersion: plan.version,
  });
  await ctx.db
    .update(migrations)
    .set({ stage: 'cutover', status: 'running' })
    .where(eq(migrations.id, m.id));
  await audit(
    ctx.db,
    workspaceId,
    actor,
    'rollback.started',
    { type: 'migration', id: m.id },
    { runId, planVersion: plan.version, cutoverRunId: cut.id },
  );
  await ctx.integrations.notify(workspaceId, {
    event: 'cutover.rolled_back',
    title: `Rollback started: ${m.name}`,
    body: `${actor.label} started a rollback to ${source.name}.`,
    link: `/migrations/${m.id}`,
    severity: 'critical',
  });
  await ctx.runner.enqueue(runId);
  return runId;
}

/** The owner's sign-off after monitoring (G.9 step 11). Hides Roll back; the old server can be retired. */
export async function signOff(
  ctx: AppContext,
  workspaceId: string,
  migrationId: string,
  actor: Actor,
  confirm: string,
) {
  const m = await loadMigration(ctx, workspaceId, migrationId);
  if (m.signedOffAt) throw conflict('Already signed off.');
  if (confirm.trim() !== m.name)
    throw new ApiError(400, 'confirmation_mismatch', `Type "${m.name}" to finish the migration.`);
  const plan = await currentPlan(ctx, m.id);
  if (!plan) throw conflict('There is no plan.');
  const cut = await latestStageRun(ctx, m.id, 'cutover', plan.version);
  const mon = await latestStageRun(ctx, m.id, 'monitor', plan.version);
  const rb = await latestStageRun(ctx, m.id, 'rollback', plan.version);
  if (cut?.state !== 'succeeded') throw conflict('Go-live has not succeeded.');
  if (rb && rb.createdAt > cut.createdAt) throw conflict('The last action was a rollback.');
  if (mon?.state !== 'succeeded' || mon.createdAt < cut.createdAt)
    throw conflict('Run the Monitor stage after go-live first.');
  await ctx.db
    .update(migrations)
    .set({ signedOffAt: new Date(), stage: 'done', status: 'healthy' })
    .where(eq(migrations.id, m.id));
  await audit(ctx.db, workspaceId, actor, 'migration.signed_off', { type: 'migration', id: m.id });
}
