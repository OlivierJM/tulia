/**
 * Approval tiers (Part B.3 #5): read needs none; additive needs one approval per plan version;
 * destructive and cutover need an individual approval per step, used once. Approvals expire and are
 * invalidated when the plan changes.
 */
import { approvals, type Db, type runSteps, type runs } from '@keelson/db';
import { type ApprovalGroup, approvalGroups, approvalKeyFor } from '@keelson/shared';
import { and, eq, gt, isNull, or } from 'drizzle-orm';

export type ApprovalCheck = { ok: true; approvalId?: string } | { ok: false; reason: string };

export async function checkApproval(
  db: Db,
  run: typeof runs.$inferSelect,
  step: typeof runSteps.$inferSelect,
): Promise<ApprovalCheck> {
  if (step.tier === 'read') return { ok: true };
  if (!run.planId || run.planVersion === null) {
    return { ok: false, reason: 'Changes can only run from an approved plan.' };
  }
  const now = new Date();
  const base = [
    eq(approvals.planId, run.planId),
    eq(approvals.planVersion, run.planVersion),
    eq(approvals.decision, 'approved'),
    isNull(approvals.invalidatedAt),
    gt(approvals.expiresAt, now),
  ];
  if (step.tier === 'additive') {
    const [a] = await db
      .select()
      .from(approvals)
      .where(and(...base, isNull(approvals.stepKey), eq(approvals.tier, 'additive')))
      .limit(1);
    return a
      ? { ok: true, approvalId: a.id }
      : { ok: false, reason: 'This plan version is not approved yet.' };
  }
  const key = approvalKeyFor(step.stepKey, step.tier);
  if (key !== step.stepKey) {
    // A group approval (cutover, rollback) covers every step of the run that first used it.
    const [g] = await db
      .select()
      .from(approvals)
      .where(
        and(
          ...base,
          eq(approvals.stepKey, key),
          or(isNull(approvals.consumedAt), eq(approvals.consumedRunId, run.id)),
        ),
      )
      .limit(1);
    return g
      ? { ok: true, approvalId: g.id }
      : { ok: false, reason: `${approvalGroups[key as ApprovalGroup].title} needs its approval.` };
  }
  const [a] = await db
    .select()
    .from(approvals)
    .where(and(...base, eq(approvals.stepKey, step.stepKey), isNull(approvals.consumedAt)))
    .limit(1);
  return a
    ? { ok: true, approvalId: a.id }
    : { ok: false, reason: `${step.title} needs its own approval.` };
}

/** Marks a destructive/cutover approval as used, so a retry needs a fresh one. */
export async function consumeApproval(db: Db, approvalId: string, runId: string): Promise<void> {
  await db
    .update(approvals)
    .set({ consumedAt: new Date(), consumedRunId: runId })
    .where(and(eq(approvals.id, approvalId), isNull(approvals.consumedAt)));
}
