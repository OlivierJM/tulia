/**
 * Runs a stage of an approved plan as one workflow run (Prepare target, Restore, Rehearse, Cut over,
 * Monitor). Stages run in order; each needs the previous one to have succeeded on the same plan version.
 */
import { approvals, migrations, rehearsals, runs } from '@keelson/db';
import { createRun, type StepSpec } from '@keelson/ops';
import type { PlanStep, Stage } from '@keelson/shared';
import { stageLabels } from '@keelson/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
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

/** Cutover unlocks after two successful rehearsals on the current plan version (Part F 7.3). */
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

/** Extra gates a stage needs. */
export const stageGates: Partial<
  Record<
    RunnableStage,
    (ctx: AppContext, migrationId: string, planVersion: number) => Promise<string | null>
  >
> = {
  cutover: async (ctx, migrationId, planVersion) => {
    const n = await passedRehearsals(ctx, migrationId, planVersion);
    return n >= REQUIRED_REHEARSALS
      ? null
      : `Cutover unlocks after ${REQUIRED_REHEARSALS} successful rehearsals on plan version ${planVersion}; ${n} so far.`;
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
) {
  const m = await loadMigration(ctx, workspaceId, migrationId);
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
    const why = await gate(ctx, m.id, plan.version);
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
      `This version of Keelson cannot run ${missing.join(', ')} yet.`,
    );
  const running = await latestStageRun(ctx, m.id, stage, plan.version);
  if (running && ['queued', 'running', 'waiting_approval'].includes(running.state))
    throw conflict(`${stageLabels[stage as Stage]} is already running.`);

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
  return runId;
}
