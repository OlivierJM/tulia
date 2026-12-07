import {
  approvals,
  backups,
  findings,
  migrations,
  plans,
  rehearsals,
  runSteps,
  runs,
  serverProfiles,
  servers,
  users,
} from '@tulia/db';
import { approvalStep, approvalsNeeded, diffPlans, groupMembers } from '@tulia/ops';
import { idParam, isApprovalGroup, operationMeta, type PlanStep, stages } from '@tulia/shared';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { ApiError, badRequest, conflict, notFound } from '../errors';
import { audit } from '../services/audit';
import {
  blockingFindings,
  createPlanVersion,
  currentPlan,
  decideApproval,
  loadMigration,
  requestApprovals,
} from '../services/plans';
import { serializeFinding } from '../services/serialize';
import {
  comparisonOf,
  comparisonWithVersion,
  cutoverPreflight,
  latestStageRun,
  runnableStages,
  signOff,
  startRollback,
  startStage,
} from '../services/stages';
import { serializeRun } from './runs';

const planStepSchema = z.object({
  key: z.string().regex(/^[a-z0-9_.-]+$/),
  stage: z.enum([...stages, 'rollback']),
  operationId: z.string(),
  title: z.string(),
  tier: z.enum(['read', 'additive', 'destructive', 'cutover']),
  server: z.enum(['source', 'target', 'none']),
  input: z.record(z.string(), z.unknown()),
  why: z.string(),
  resolves: z.array(z.string()),
});

function serializeApproval(a: typeof approvals.$inferSelect, extra: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: a.id,
    planId: a.planId,
    planVersion: a.planVersion,
    stepKey: a.stepKey,
    operationId: a.operationId,
    serverId: a.serverId,
    tier: a.tier,
    decision: a.decision,
    comment: a.comment,
    requestedBy: a.requestedBy,
    decidedBy: a.decidedBy,
    decidedAt: a.decidedAt?.toISOString() ?? null,
    expiresAt: a.expiresAt.toISOString(),
    expired: a.decision === 'pending' && a.expiresAt <= now,
    invalidated: Boolean(a.invalidatedAt),
    invalidatedReason: a.invalidatedReason,
    consumed: Boolean(a.consumedAt),
    ...extra,
  };
}

function stageProgress(stage: string) {
  const i = stages.indexOf(stage as (typeof stages)[number]);
  return { index: Math.max(i, 0), total: stages.length };
}

export const migrationRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get('/migrations', { schema: { tags: ['migrations'] } }, async (req) => {
      const auth = requirePermission(req, 'read');
      const rows = await ctx.db
        .select()
        .from(migrations)
        .where(eq(migrations.workspaceId, auth.workspaceId))
        .orderBy(desc(migrations.createdAt));
      const ids = [
        ...new Set(
          rows
            .flatMap((m) => [m.sourceServerId, m.targetServerId])
            .filter((x): x is string => Boolean(x)),
        ),
      ];
      const names = ids.length
        ? await ctx.db
            .select({ id: servers.id, name: servers.name })
            .from(servers)
            .where(inArray(servers.id, ids))
        : [];
      const byId = new Map(names.map((n) => [n.id, n.name]));
      const pending = rows.length
        ? await ctx.db
            .select({ planId: approvals.planId, migrationId: plans.migrationId })
            .from(approvals)
            .innerJoin(plans, eq(plans.id, approvals.planId))
            .where(
              and(
                eq(approvals.workspaceId, auth.workspaceId),
                eq(approvals.decision, 'pending'),
                isNull(approvals.invalidatedAt),
              ),
            )
        : [];
      return {
        items: rows.map((m) => ({
          id: m.id,
          name: m.name,
          stage: m.stage,
          status: m.status,
          progress: stageProgress(m.stage),
          sourceServerId: m.sourceServerId,
          sourceName: byId.get(m.sourceServerId) ?? null,
          targetServerId: m.targetServerId,
          targetName: m.targetServerId
            ? (byId.get(m.targetServerId) ?? null)
            : ((m.draft.targetName as string | undefined) ?? null),
          pendingApprovals: pending.filter((p) => p.migrationId === m.id).length,
          createdAt: m.createdAt.toISOString(),
        })),
      };
    });

    app.post(
      '/migrations',
      {
        schema: {
          tags: ['migrations'],
          body: z.object({
            name: z.string().trim().min(2).max(80),
            sourceServerId: z.uuid(),
            targetServerId: z.uuid().optional(),
            targetName: z
              .string()
              .regex(/^[a-z0-9][a-z0-9-]*$/)
              .optional(),
            profileId: z.uuid().optional(),
            kit: z.literal('laravel-release').default('laravel-release'),
          }),
        },
      },
      async (req, reply) => {
        const auth = requirePermission(req, 'migrations.write');
        const b = req.body;
        const ids = [b.sourceServerId, b.targetServerId].filter((x): x is string => Boolean(x));
        const found = await ctx.db
          .select({ id: servers.id })
          .from(servers)
          .where(and(eq(servers.workspaceId, auth.workspaceId), inArray(servers.id, ids)));
        if (found.length !== ids.length)
          throw badRequest('A selected server does not exist in this workspace.');
        if (b.targetServerId === b.sourceServerId)
          throw badRequest('The old server and the new server must be different servers.');
        const [m] = await ctx.db
          .insert(migrations)
          .values({
            workspaceId: auth.workspaceId,
            name: b.name,
            sourceServerId: b.sourceServerId,
            targetServerId: b.targetServerId ?? null,
            profileId: b.profileId ?? null,
            kit: b.kit,
            stage: 'discover',
            draft: { targetName: b.targetName ?? null },
            createdBy: auth.userId,
          })
          .returning();
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'migration.created',
          { type: 'migration', id: m!.id },
          { name: m!.name },
        );
        reply.code(201);
        return { id: m!.id };
      },
    );

    app.patch(
      '/migrations/:id',
      {
        schema: {
          tags: ['migrations'],
          params: idParam,
          body: z.object({
            name: z.string().trim().min(2).max(80).optional(),
            targetServerId: z.uuid().nullable().optional(),
            targetName: z
              .string()
              .regex(/^[a-z0-9][a-z0-9-]*$/)
              .optional(),
            profileId: z.uuid().optional(),
            draft: z.record(z.string(), z.unknown()).optional(),
          }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'migrations.write');
        const m = await loadMigration(ctx, auth.workspaceId, req.params.id);
        const { draft, targetName, ...rest } = req.body;
        await ctx.db
          .update(migrations)
          .set({
            ...rest,
            draft: { ...m.draft, ...(draft ?? {}), ...(targetName ? { targetName } : {}) },
          })
          .where(eq(migrations.id, m.id));
        return { ok: true };
      },
    );

    app.get(
      '/migrations/:id',
      { schema: { tags: ['migrations'], params: idParam } },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const m = await loadMigration(ctx, auth.workspaceId, req.params.id);
        const serverRows = await ctx.db
          .select()
          .from(servers)
          .where(
            inArray(
              servers.id,
              [m.sourceServerId, m.targetServerId].filter((x): x is string => Boolean(x)),
            ),
          );
        const source = serverRows.find((s) => s.id === m.sourceServerId);
        const target = serverRows.find((s) => s.id === m.targetServerId);
        const [profile] = m.profileId
          ? await ctx.db.select().from(serverProfiles).where(eq(serverProfiles.id, m.profileId))
          : [];
        const plan = await currentPlan(ctx, m.id);
        const planApprovals = plan
          ? await ctx.db
              .select()
              .from(approvals)
              .where(eq(approvals.planId, plan.id))
              .orderBy(asc(approvals.createdAt))
          : [];
        const deciders = planApprovals
          .map((a) => a.decidedBy)
          .filter((x): x is string => Boolean(x));
        const names = deciders.length
          ? await ctx.db
              .select({ id: users.id, name: users.name })
              .from(users)
              .where(inArray(users.id, deciders))
          : [];
        const blockers = await blockingFindings(ctx, m);
        const migFindings = await ctx.db
          .select()
          .from(findings)
          .where(
            and(
              eq(findings.status, 'open'),
              or(
                eq(findings.migrationId, m.id),
                inArray(
                  findings.serverId,
                  serverRows.map((s) => s.id),
                ),
              ),
            ),
          );
        const runRows = await ctx.db
          .select()
          .from(runs)
          .where(eq(runs.migrationId, m.id))
          .orderBy(desc(runs.createdAt))
          .limit(30);
        const stageRuns: Record<
          string,
          {
            runId: string;
            state: string;
            createdAt: string;
            steps: { key: string; status: string; error: string | null }[];
          }
        > = {};
        if (plan) {
          for (const st of [...runnableStages, 'rollback'] as const) {
            const r = await latestStageRun(ctx, m.id, st, plan.version);
            if (!r) continue;
            const rs = await ctx.db
              .select()
              .from(runSteps)
              .where(eq(runSteps.runId, r.id))
              .orderBy(asc(runSteps.position));
            stageRuns[st] = {
              runId: r.id,
              state: r.state,
              createdAt: r.createdAt.toISOString(),
              steps: rs.map((x) => ({ key: x.stepKey, status: x.status, error: x.error })),
            };
          }
        }
        const backupRows = await ctx.db
          .select()
          .from(backups)
          .where(eq(backups.migrationId, m.id))
          .orderBy(desc(backups.createdAt))
          .limit(50);
        const rehearsalRows = await ctx.db
          .select()
          .from(rehearsals)
          .where(eq(rehearsals.migrationId, m.id))
          .orderBy(desc(rehearsals.createdAt));
        const steps = (plan?.steps ?? []) as PlanStep[];
        const need = approvalsNeeded(steps);
        return {
          id: m.id,
          name: m.name,
          stage: m.stage,
          status: m.status,
          kit: m.kit,
          draft: m.draft,
          signedOffAt: m.signedOffAt?.toISOString() ?? null,
          source: source
            ? {
                id: source.id,
                name: source.name,
                host: source.host,
                phpVersion: source.phpVersion,
                status: source.status,
              }
            : null,
          target: target
            ? {
                id: target.id,
                name: target.name,
                host: target.host,
                phpVersion: target.phpVersion,
                status: target.status,
              }
            : null,
          targetName: target?.name ?? (m.draft.targetName as string | null | undefined) ?? null,
          profile: profile
            ? { id: profile.id, name: profile.name, version: profile.version, spec: profile.spec }
            : null,
          plan: plan
            ? {
                id: plan.id,
                version: plan.version,
                status: plan.status,
                steps,
                reasons: plan.reasons,
                createdAt: plan.createdAt.toISOString(),
                approvalsNeeded: { planWide: need.planWide, individual: need.individual.length },
              }
            : null,
          preflight: plan ? await cutoverPreflight(ctx, m, plan) : [],
          rollbackWrites: (m.draft.rollbackWrites as Record<string, unknown> | undefined) ?? null,
          serverComparison: await comparisonWithVersion(ctx, m),
          approvals: planApprovals.map((a) =>
            serializeApproval(a, {
              decidedByName: names.find((n) => n.id === a.decidedBy)?.name ?? null,
            }),
          ),
          blockingFindings: blockers.map((f) => serializeFinding(f)),
          findings: migFindings.map((f) =>
            serializeFinding(f, serverRows.find((s) => s.id === f.serverId)?.name),
          ),
          runs: runRows.map((r) => serializeRun(r)),
          stageRuns,
          backups: backupRows.map((b) => ({
            id: b.id,
            kind: b.kind,
            serverName: serverRows.find((x) => x.id === b.serverId)?.name ?? null,
            location: b.location.split(':').slice(2).join(':'),
            sizeBytes: b.sizeBytes,
            sha256: Object.values(b.checksums)[0] ?? null,
            verifiedAt: b.verifiedAt?.toISOString() ?? null,
            runId: b.runId,
            createdAt: b.createdAt.toISOString(),
          })),
          rehearsals: rehearsalRows.map((r) => ({
            id: r.id,
            planVersion: r.planVersion,
            status: r.status,
            checks: r.checks,
            githubRunUrl: r.githubRunUrl,
            createdAt: r.createdAt.toISOString(),
          })),
        };
      },
    );

    app.post(
      '/migrations/:id/stages/:stage/run',
      {
        schema: {
          tags: ['migrations'],
          params: z.object({ id: z.uuid(), stage: z.enum(runnableStages) }),
          body: z.object({ confirm: z.string().max(200).optional() }).nullish(),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'operations.run');
        const runId = await startStage(
          ctx,
          auth.workspaceId,
          req.params.id,
          req.params.stage,
          actorOf(req),
          { confirm: req.body?.confirm },
        );
        return { runId };
      },
    );

    app.post(
      '/migrations/:id/rollback',
      {
        schema: {
          tags: ['migrations'],
          params: idParam,
          body: z.object({ confirm: z.string().max(200) }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'operations.run');
        const runId = await startRollback(
          ctx,
          auth.workspaceId,
          req.params.id,
          actorOf(req),
          req.body.confirm,
        );
        return { runId };
      },
    );

    app.post(
      '/migrations/:id/comparison/accept',
      {
        schema: {
          tags: ['migrations'],
          params: idParam,
          body: z.object({ at: z.string().max(40), note: z.string().max(500).optional() }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'approvals.decide');
        const m = await loadMigration(ctx, auth.workspaceId, req.params.id);
        const report = comparisonOf(m);
        if (!report) throw conflict('There is no server comparison to accept.');
        // The caller names the report it reviewed, so a newer report is never accepted unseen.
        if (report.at !== req.body.at)
          throw conflict('The comparison changed since you opened it. Review the new report.');
        if (report.blocking === 0) throw conflict('Nothing to accept: no blocking differences.');
        if (report.accepted) throw conflict('Already accepted.');
        const actor = actorOf(req);
        const accepted = {
          by: actor.id,
          name: actor.label,
          at: new Date().toISOString(),
          note: req.body.note?.trim() || null,
        };
        // Only the report the approver reviewed gets the acceptance: if a new comparison landed after
        // the read above, nothing is written and the approver reviews the new one.
        const updated = await ctx.db
          .update(migrations)
          .set({
            draft: sql`jsonb_set(${migrations.draft}, '{serverComparison,accepted}', ${JSON.stringify(accepted)}::jsonb)`,
          })
          .where(
            and(
              eq(migrations.id, m.id),
              sql`${migrations.draft}->'serverComparison'->>'at' = ${report.at}`,
              sql`jsonb_typeof(${migrations.draft}->'serverComparison'->'accepted') IS DISTINCT FROM 'object'`,
            ),
          )
          .returning({ id: migrations.id });
        if (updated.length === 0)
          throw conflict('The comparison changed since you opened it. Review the new report.');
        await audit(
          ctx.db,
          auth.workspaceId,
          actor,
          'comparison.accepted',
          { type: 'migration', id: m.id },
          { reportAt: report.at, blocking: report.blocking, note: accepted.note },
        );
        return { ok: true };
      },
    );

    app.post(
      '/migrations/:id/sign-off',
      {
        schema: {
          tags: ['migrations'],
          params: idParam,
          body: z.object({ confirm: z.string().max(200) }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'migrations.write');
        await signOff(ctx, auth.workspaceId, req.params.id, actorOf(req), req.body.confirm);
        return { ok: true };
      },
    );

    app.post(
      '/migrations/:id/plans',
      { schema: { tags: ['migrations'], params: idParam } },
      async (req, reply) => {
        const auth = requirePermission(req, 'migrations.write');
        const m = await loadMigration(ctx, auth.workspaceId, req.params.id);
        const plan = await createPlanVersion(ctx, m, actorOf(req));
        reply.code(201);
        return { id: plan.id, version: plan.version };
      },
    );

    app.put(
      '/plans/:id/steps',
      {
        schema: {
          tags: ['migrations'],
          params: idParam,
          body: z.object({ steps: z.array(planStepSchema).min(1) }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'migrations.write');
        const [plan] = await ctx.db
          .select()
          .from(plans)
          .where(and(eq(plans.id, req.params.id), eq(plans.workspaceId, auth.workspaceId)));
        if (!plan) throw notFound('Plan');
        if (!plan.migrationId)
          throw badRequest('A server action cannot be edited; request a new one.');
        const latest = await currentPlan(ctx, plan.migrationId);
        if (latest?.id !== plan.id) throw conflict('Edit the newest plan version.');
        for (const s of req.body.steps) {
          const meta = operationMeta[s.operationId];
          if (!meta) throw badRequest(`${s.operationId} is not in the operation catalog.`);
          if (meta.tier !== s.tier)
            throw badRequest(
              `${s.operationId} is a ${meta.tier} operation; its tier cannot be changed.`,
            );
        }
        const keys = req.body.steps.map((s) => s.key);
        if (new Set(keys).size !== keys.length) throw badRequest('Step keys must be unique.');
        const m = await loadMigration(ctx, auth.workspaceId, plan.migrationId);
        const next = await createPlanVersion(ctx, m, actorOf(req), req.body.steps as PlanStep[]);
        return { id: next.id, version: next.version };
      },
    );

    app.get(
      '/plans/:id/diff',
      { schema: { tags: ['migrations'], params: idParam } },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const [plan] = await ctx.db
          .select()
          .from(plans)
          .where(and(eq(plans.id, req.params.id), eq(plans.workspaceId, auth.workspaceId)));
        if (!plan) throw notFound('Plan');
        if (!plan.migrationId) return { againstVersion: null, added: [], removed: [], changed: [] };
        // Compare with the newest earlier version that had approvals decided (the last approved one).
        const earlier = await ctx.db
          .select()
          .from(plans)
          .where(eq(plans.migrationId, plan.migrationId))
          .orderBy(desc(plans.version));
        let base: typeof plan | undefined;
        for (const p of earlier.filter((x) => x.version < plan.version)) {
          const [a] = await ctx.db
            .select()
            .from(approvals)
            .where(and(eq(approvals.planId, p.id), eq(approvals.decision, 'approved')))
            .limit(1);
          if (a) {
            base = p;
            break;
          }
        }
        base ??= earlier.find((x) => x.version === plan.version - 1);
        if (!base) return { againstVersion: null, added: [], removed: [], changed: [] };
        return {
          againstVersion: base.version,
          ...diffPlans(base.steps as PlanStep[], plan.steps as PlanStep[]),
        };
      },
    );

    app.post(
      '/plans/:id/request-approvals',
      { schema: { tags: ['approvals'], params: idParam } },
      async (req) => {
        const auth = requirePermission(req, 'migrations.write');
        const created = await requestApprovals(ctx, req.params.id, auth, actorOf(req));
        return { created };
      },
    );

    app.get(
      '/approvals',
      {
        schema: {
          tags: ['approvals'],
          querystring: z.object({
            status: z.enum(['pending', 'decided', 'all']).default('pending'),
          }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const rows = await ctx.db
          .select({ a: approvals, plan: plans, migration: migrations })
          .from(approvals)
          .innerJoin(plans, eq(plans.id, approvals.planId))
          .leftJoin(migrations, eq(migrations.id, plans.migrationId))
          .where(eq(approvals.workspaceId, auth.workspaceId))
          .orderBy(desc(approvals.createdAt))
          .limit(200);
        const filtered = rows.filter(({ a }) =>
          req.query.status === 'all'
            ? true
            : req.query.status === 'pending'
              ? a.decision === 'pending' && !a.invalidatedAt && a.expiresAt > new Date()
              : a.decision !== 'pending',
        );
        // Approvals requested before the new server existed resolve their server through the step's role.
        const serverOf = (r: (typeof filtered)[number]) => {
          if (r.a.serverId) return r.a.serverId;
          if (!r.migration) return r.plan.serverId;
          const role = approvalStep(r.plan.steps as PlanStep[], r.a.stepKey)?.server;
          return role === 'source' ? r.migration.sourceServerId : r.migration.targetServerId;
        };
        const serverIds = [
          ...new Set(filtered.map(serverOf).filter((x): x is string => Boolean(x))),
        ];
        const names = serverIds.length
          ? await ctx.db
              .select({ id: servers.id, name: servers.name })
              .from(servers)
              .where(inArray(servers.id, serverIds))
          : [];
        return {
          items: await Promise.all(
            filtered.map(async ({ a, plan, migration }) => {
              const steps = plan.steps as PlanStep[];
              // A server action's single step is the subject of its approval, whatever its tier.
              const step = approvalStep(steps, a.stepKey) ?? (migration ? undefined : steps[0]);
              const group = isApprovalGroup(a.stepKey) ? a.stepKey : null;
              const blockers =
                a.tier === 'additive' && migration ? await blockingFindings(ctx, migration) : [];
              return serializeApproval(a, {
                migrationId: migration?.id ?? null,
                migrationName: migration?.name ?? null,
                planServerId: plan.serverId,
                serverName:
                  names.find((n) => n.id === serverOf({ a, plan, migration }))?.name ?? null,
                step: step ?? null,
                groupSteps: group
                  ? groupMembers(steps, group).map((s) => ({
                      key: s.key,
                      title: s.title,
                      server: s.server,
                      why: s.why,
                    }))
                  : null,
                planSummary: step
                  ? null
                  : {
                      additiveSteps: steps
                        .filter((s) => s.tier === 'additive')
                        .map((s) => ({
                          key: s.key,
                          title: s.title,
                          stage: s.stage,
                          server: s.server,
                          why: s.why,
                        })),
                      totalSteps: steps.length,
                    },
                undo:
                  (group === 'cutover'
                    ? 'Roll back moves traffic to the old server again; it has its own approval.'
                    : group === 'rollback'
                      ? 'Go live again from the Go live stage once the cause is fixed.'
                      : null) ??
                  operationMeta[a.operationId ?? '']?.undo ??
                  'Each reversible step can be undone on the new server; the old server is not changed.',
                blockingFindings: blockers.map((f) => ({ id: f.id, title: f.title })),
              });
            }),
          ),
        };
      },
    );

    app.post(
      '/approvals/:id/decide',
      {
        schema: {
          tags: ['approvals'],
          params: idParam,
          body: z.object({
            decision: z.enum(['approved', 'rejected']),
            comment: z.string().max(2000).optional(),
            confirmName: z.string().max(100).optional(),
          }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        if (req.body.decision === 'rejected' && !req.body.comment?.trim()) {
          throw new ApiError(
            400,
            'comment_required',
            'Say why you are rejecting so the requester knows what to change.',
          );
        }
        await decideApproval(ctx, req.params.id, req.body, auth, actorOf(req));
        return { ok: true };
      },
    );
  }) satisfies FastifyPluginAsyncZod;
