/**
 * Server actions: changes to one server outside any migration (PHP versions for now). Each request is
 * a one-step plan on that server with the same approval rules as a migration plan (an additive step
 * needs one approval, a destructive step its own with the server name typed, never the requester's
 * own), and a run that waits for the approval, makes the change, then rescans the server.
 */

import { evaluatePhpVersion } from '@tulia/analyzers';
import { approvals, plans, runs, servers, workspaces } from '@tulia/db';
import { createRun, latestDiscovery, phpPolicy } from '@tulia/ops';
import { type DiscoveryData, operationMeta, type PlanStep } from '@tulia/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { AuthState } from '../auth/plugin';
import type { AppContext } from '../context';
import { conflict } from '../errors';
import { discoveryStepSpecs } from '../routes/discovery';
import { getServer } from '../routes/servers';
import { type Actor, audit } from './audit';

export type PhpAction = { action: 'set_default' | 'remove'; version: string };

const ACTIVE = ['queued', 'running', 'waiting_approval'] as const;

const branchOf = (v: string | null | undefined) =>
  v ? (/^(\d+\.\d+)/.exec(v)?.[1] ?? null) : null;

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
  const [active] = await ctx.db
    .select({ id: runs.id, state: runs.state, title: runs.title, planId: runs.planId })
    .from(runs)
    .innerJoin(plans, eq(plans.id, runs.planId))
    .where(and(eq(plans.serverId, server.id), inArray(runs.state, [...ACTIVE])))
    .orderBy(desc(runs.createdAt))
    .limit(1);
  const [waiting] = active?.planId
    ? await ctx.db
        .select({ id: approvals.id })
        .from(approvals)
        .where(and(eq(approvals.planId, active.planId), eq(approvals.decision, 'pending')))
        .limit(1)
    : [];
  return {
    scannedAt: disc?.createdAt.toISOString() ?? null,
    cliVersion,
    laravelVersion,
    branches,
    pending: active ? { ...active, awaitingApproval: Boolean(waiting) } : null,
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
    throw conflict(`${server.name} already has a PHP change in progress: ${state.pending.title}.`);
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
      steps: [step],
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
    stepKey: meta.tier === 'additive' ? null : step.key,
    operationId: meta.tier === 'additive' ? null : operationId,
    serverId: server.id,
    tier: meta.tier,
    requestedBy: auth.userId,
    expiresAt,
  });
  const runId = await createRun(ctx.db, ctx.registry, {
    workspaceId: auth.workspaceId,
    kind: 'workflow',
    workflow: 'server_action',
    title,
    createdBy: actor.id,
    planId: plan!.id,
    planVersion: plan!.version,
    steps: [
      {
        stepKey: step.key,
        title,
        operationId,
        role: 'target',
        serverId: server.id,
        input: step.input,
      },
      ...(await discoveryStepSpecs(ctx, server)),
    ],
  });
  await audit(
    ctx.db,
    auth.workspaceId,
    actor,
    'server_action.requested',
    { type: 'server', id: server.id },
    { operationId, version: req.version, planId: plan!.id, runId },
  );
  await ctx.integrations.notify(auth.workspaceId, {
    event: 'approval.requested',
    title: `Approval requested: ${title}`,
    body: `${actor.label} asked to ${req.action === 'set_default' ? 'make' : 'remove'} PHP ${req.version}${req.action === 'set_default' ? ' the default' : ''} on ${server.name}.`,
    link: '/approvals',
    severity: 'warning',
  });
  // The run waits for the approval and continues on its own once it is given.
  await ctx.runner.enqueue(runId);
  return { planId: plan!.id, runId };
}

/** Server-plan approvals name the server itself; nothing else blocks them. */
export async function serverOfPlan(ctx: AppContext, plan: typeof plans.$inferSelect) {
  if (!plan.serverId) return null;
  const [srv] = await ctx.db.select().from(servers).where(eq(servers.id, plan.serverId));
  return srv ?? null;
}
