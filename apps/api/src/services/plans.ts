/**
 * Plans and approvals (Part B.3 #5, F 3.4). Approvals are bound to a plan version, an operation,
 * a server and an expiry; editing a plan invalidates them; destructive and go-live steps need an
 * individual approval with the server name typed; blocking findings prevent plan approval.
 */
import {
  approvals,
  findings,
  memberships,
  migrations,
  plans,
  runs,
  serverProfiles,
  servers,
  workspaces,
} from '@tulia/db';
import { approvalStep, approvalsNeeded, generatePlan, latestDiscovery } from '@tulia/ops';
import {
  can,
  type DiscoveryData,
  type PlanStep,
  type Role,
  serverProfileSpecSchema,
} from '@tulia/shared';
import { and, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import type { AuthState } from '../auth/plugin';
import type { AppContext } from '../context';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors';
import { type Actor, audit } from './audit';

export async function loadMigration(ctx: AppContext, workspaceId: string, id: string) {
  const [m] = await ctx.db
    .select()
    .from(migrations)
    .where(and(eq(migrations.id, id), eq(migrations.workspaceId, workspaceId)));
  if (!m) throw notFound('Migration');
  return m;
}

export async function currentPlan(ctx: AppContext, migrationId: string) {
  const [p] = await ctx.db
    .select()
    .from(plans)
    .where(eq(plans.migrationId, migrationId))
    .orderBy(desc(plans.version))
    .limit(1);
  return p ?? null;
}

export async function blockingFindings(ctx: AppContext, m: typeof migrations.$inferSelect) {
  const serverIds = [m.sourceServerId, m.targetServerId].filter((x): x is string => Boolean(x));
  return ctx.db
    .select()
    .from(findings)
    .where(
      and(
        eq(findings.workspaceId, m.workspaceId),
        eq(findings.status, 'open'),
        eq(findings.blocking, true),
        or(inArray(findings.serverId, serverIds), eq(findings.migrationId, m.id)),
      ),
    );
}

/** Generates (or stores edited) steps as the next plan version, invalidating earlier approvals. */
export async function createPlanVersion(
  ctx: AppContext,
  m: typeof migrations.$inferSelect,
  actor: Actor,
  edited?: PlanStep[],
) {
  let steps: PlanStep[];
  let reasons: Record<string, unknown> = {};
  if (edited) {
    steps = edited;
  } else {
    const disc = await latestDiscovery(ctx.db, m.sourceServerId);
    if (!disc)
      throw new ApiError(
        409,
        'no_discovery',
        'Scan the old server first: the plan is built from it.',
      );
    if (!m.profileId) throw badRequest('Choose a server profile for the new server first.');
    const [prof] = await ctx.db
      .select()
      .from(serverProfiles)
      .where(eq(serverProfiles.id, m.profileId));
    const profile = serverProfileSpecSchema.parse(prof!.spec);
    const [source] = await ctx.db.select().from(servers).where(eq(servers.id, m.sourceServerId));
    const target = m.targetServerId
      ? (await ctx.db.select().from(servers).where(eq(servers.id, m.targetServerId)))[0]
      : undefined;
    const open = await ctx.db
      .select({ rule: findings.rule })
      .from(findings)
      .where(and(eq(findings.serverId, m.sourceServerId), eq(findings.status, 'open')));
    const generated = generatePlan({
      sourceName: source!.name,
      targetName: target?.name ?? (m.draft.targetName as string | undefined) ?? profile.name,
      discovery: disc.data as unknown as DiscoveryData,
      profile,
      targetExists: Boolean(target),
      findingRules: open.map((f) => f.rule),
      kit: 'laravel-release',
    });
    steps = generated.steps;
    reasons = generated.reasons as unknown as Record<string, unknown>;
  }
  const prev = await currentPlan(ctx, m.id);
  const [plan] = await ctx.db
    .insert(plans)
    .values({
      workspaceId: m.workspaceId,
      migrationId: m.id,
      version: (prev?.version ?? 0) + 1,
      steps,
      reasons: edited ? (prev?.reasons ?? {}) : reasons,
      createdBy: actor.id,
    })
    .returning();
  if (prev) {
    // Every earlier version is replaced; the new one (inserted above as a draft) stays current.
    await ctx.db
      .update(plans)
      .set({ status: 'superseded' })
      .where(
        and(
          eq(plans.migrationId, m.id),
          ne(plans.id, plan!.id),
          inArray(plans.status, ['draft', 'approval_requested', 'approved']),
        ),
      );
    const invalidated = await ctx.db
      .update(approvals)
      .set({
        invalidatedAt: new Date(),
        invalidatedReason: `Plan version ${plan!.version} replaced version ${prev.version}.`,
      })
      .where(and(eq(approvals.planId, prev.id), isNull(approvals.invalidatedAt)))
      .returning({ id: approvals.id });
    if (invalidated.length)
      await audit(
        ctx.db,
        m.workspaceId,
        actor,
        'approvals.invalidated',
        { type: 'plan', id: prev.id },
        { count: invalidated.length, newVersion: plan!.version },
      );
  }
  // Stage runs count per plan version, so a new version starts again from Plan. From go-live on the
  // stage stays: traffic may already be on the new server.
  if (['discover', 'prepare', 'restore', 'rehearse'].includes(m.stage))
    await ctx.db.update(migrations).set({ stage: 'plan' }).where(eq(migrations.id, m.id));
  await audit(
    ctx.db,
    m.workspaceId,
    actor,
    edited ? 'plan.edited' : 'plan.generated',
    { type: 'plan', id: plan!.id },
    { migrationId: m.id, version: plan!.version, steps: steps.length },
  );
  return plan!;
}

async function ttlHours(ctx: AppContext, workspaceId: string) {
  const [ws] = await ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  return ws?.settings.approvalTtlHours ?? 72;
}

function serverForStep(m: typeof migrations.$inferSelect, s: PlanStep): string | null {
  if (s.server === 'source') return m.sourceServerId;
  return m.targetServerId;
}

/** Creates the pending approvals a plan version needs (idempotent). */
export async function requestApprovals(
  ctx: AppContext,
  planId: string,
  auth: AuthState,
  actor: Actor,
) {
  const [plan] = await ctx.db
    .select()
    .from(plans)
    .where(and(eq(plans.id, planId), eq(plans.workspaceId, auth.workspaceId)));
  if (!plan) throw notFound('Plan');
  if (plan.status === 'superseded')
    throw conflict('This plan version was replaced. Review the newest version.');
  if (!plan.migrationId)
    throw conflict('A server action asks for its approval when it is requested.');
  const m = await loadMigration(ctx, auth.workspaceId, plan.migrationId);
  const steps = plan.steps as PlanStep[];
  const need = approvalsNeeded(steps);
  const existing = await ctx.db
    .select()
    .from(approvals)
    .where(and(eq(approvals.planId, plan.id), isNull(approvals.invalidatedAt)));
  const expiresAt = new Date(Date.now() + (await ttlHours(ctx, auth.workspaceId)) * 3_600_000);
  const rows: (typeof approvals.$inferInsert)[] = [];
  const live = (stepKey: string | null) =>
    existing.some(
      (a) =>
        a.stepKey === stepKey &&
        a.decision !== 'rejected' &&
        a.expiresAt > new Date() &&
        !a.consumedAt,
    );
  if (need.planWide && !live(null)) {
    rows.push({
      workspaceId: auth.workspaceId,
      planId: plan.id,
      planVersion: plan.version,
      stepKey: null,
      operationId: null,
      serverId: m.targetServerId,
      tier: 'additive',
      requestedBy: auth.userId,
      expiresAt,
    });
  }
  for (const s of need.individual) {
    if (live(s.key)) continue;
    rows.push({
      workspaceId: auth.workspaceId,
      planId: plan.id,
      planVersion: plan.version,
      stepKey: s.key,
      operationId: s.operationId,
      serverId: serverForStep(m, s),
      tier: s.tier,
      requestedBy: auth.userId,
      expiresAt,
    });
  }
  if (rows.length) await ctx.db.insert(approvals).values(rows);
  await ctx.db.update(plans).set({ status: 'approval_requested' }).where(eq(plans.id, plan.id));
  await audit(
    ctx.db,
    auth.workspaceId,
    actor,
    'approvals.requested',
    { type: 'plan', id: plan.id },
    { version: plan.version, created: rows.length },
  );
  if (rows.length) {
    await ctx.integrations.notify(auth.workspaceId, {
      event: 'approval.requested',
      title: `Approval requested: ${m.name} plan v${plan.version}`,
      body: `${rows.length} approval${rows.length === 1 ? '' : 's'} needed (${need.planWide ? 'the plan' : ''}${need.planWide && need.individual.length ? ' and ' : ''}${need.individual.length ? `${need.individual.length} individual steps` : ''}).`,
      link: `/approvals`,
      severity: 'warning',
    });
  }
  return rows.length;
}

export interface DecideInput {
  decision: 'approved' | 'rejected';
  comment?: string | undefined;
  confirmName?: string | undefined;
}

export async function decideApproval(
  ctx: AppContext,
  approvalId: string,
  input: DecideInput,
  auth: AuthState,
  actor: Actor,
) {
  if (!can(auth.role, 'approvals.decide'))
    throw forbidden('Only approvers, admins and owners can decide approvals.');
  const [a] = await ctx.db
    .select()
    .from(approvals)
    .where(and(eq(approvals.id, approvalId), eq(approvals.workspaceId, auth.workspaceId)));
  if (!a) throw notFound('Approval');
  if (a.decision !== 'pending') throw conflict(`This approval was already ${a.decision}.`);
  if (a.invalidatedAt)
    throw conflict(
      `This approval no longer applies: ${a.invalidatedReason ?? 'the plan changed'}.`,
    );
  if (a.expiresAt <= new Date())
    throw conflict('This approval request expired. Request approvals again.');
  const [plan] = await ctx.db.select().from(plans).where(eq(plans.id, a.planId));
  if (!plan || plan.status === 'superseded')
    throw conflict('The plan was replaced by a newer version.');
  // A plan belongs to a migration, or (a server action) to one server.
  const m = plan.migrationId ? await loadMigration(ctx, auth.workspaceId, plan.migrationId) : null;
  const [planServer] = plan.serverId
    ? await ctx.db.select().from(servers).where(eq(servers.id, plan.serverId))
    : [];

  // Four eyes: the requester cannot approve their own request unless they are the only decider.
  if (input.decision === 'approved' && a.requestedBy === auth.userId) {
    const deciders = (
      await ctx.db
        .select({ role: memberships.role })
        .from(memberships)
        .where(eq(memberships.workspaceId, auth.workspaceId))
    ).filter((r) => can(r.role as Role, 'approvals.decide'));
    if (deciders.length > 1) throw forbidden('Someone else must approve a request you made.');
  }

  if (input.decision === 'approved') {
    if (a.tier === 'additive' && m) {
      const blockers = await blockingFindings(ctx, m);
      if (blockers.length) {
        throw new ApiError(
          409,
          'blocked',
          `${blockers.length} blocking issue${blockers.length === 1 ? '' : 's'} must be resolved before this plan can be approved.`,
          {
            findings: blockers.map((f) => ({ id: f.id, title: f.title })),
          },
        );
      }
    }
    if (a.tier === 'destructive' || a.tier === 'cutover') {
      // The step may target a server created after the approval was requested (CREATE_INSTANCE).
      const role = approvalStep(plan.steps as PlanStep[], a.stepKey)?.server;
      const serverId =
        a.serverId ??
        planServer?.id ??
        (m ? (role === 'source' ? m.sourceServerId : m.targetServerId) : null);
      const [srv] = serverId
        ? await ctx.db.select().from(servers).where(eq(servers.id, serverId))
        : [];
      if (srv && !a.serverId)
        await ctx.db.update(approvals).set({ serverId: srv.id }).where(eq(approvals.id, a.id));
      const expected = srv?.name ?? m?.name ?? '';
      if ((input.confirmName ?? '').trim() !== expected) {
        throw new ApiError(
          400,
          'confirmation_mismatch',
          `Type the server name "${expected}" to approve this step.`,
        );
      }
    }
  }

  await ctx.db
    .update(approvals)
    .set({
      decision: input.decision,
      decidedBy: auth.userId,
      decidedAt: new Date(),
      comment: input.comment ?? null,
    })
    .where(eq(approvals.id, a.id));
  await audit(
    ctx.db,
    auth.workspaceId,
    actor,
    `approval.${input.decision}`,
    { type: 'approval', id: a.id },
    {
      planId: plan.id,
      planVersion: plan.version,
      stepKey: a.stepKey,
      operationId: a.operationId,
      tier: a.tier,
    },
  );

  // When every approval of this version is in, mark the plan approved.
  const all = await ctx.db
    .select()
    .from(approvals)
    .where(and(eq(approvals.planId, plan.id), isNull(approvals.invalidatedAt)));
  if (all.every((x) => x.decision === 'approved'))
    await ctx.db.update(plans).set({ status: 'approved' }).where(eq(plans.id, plan.id));

  // Runs waiting for this approval can continue.
  const waiting = await ctx.db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.planId, plan.id), eq(runs.state, 'waiting_approval')));
  if (input.decision === 'approved')
    for (const r of waiting) {
      await ctx.db.update(runs).set({ state: 'queued' }).where(eq(runs.id, r.id));
      await ctx.runner.enqueue(r.id);
    }
  // A rejected server action is over: its run would otherwise wait until the approval expires.
  if (input.decision === 'rejected' && plan.serverId) {
    for (const r of waiting)
      await ctx.db
        .update(runs)
        .set({ state: 'cancelled', finishedAt: new Date() })
        .where(eq(runs.id, r.id));
    await ctx.db.update(plans).set({ status: 'superseded' }).where(eq(plans.id, plan.id));
  }
}
