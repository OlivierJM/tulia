# 0009 Approvals: four eyes, typed confirmation, invalidation on edit

- Status: accepted · 2026-11-12

## Context
B.3 #5 defines approval tiers; D.1 #3 asks for typed confirmation on destructive and cutover actions.
The plan does not say whether a requester may approve their own request.

## Decision
- A plan version needs one plan-wide approval if it has additive steps, plus one individual approval
  per destructive or cutover step. Approvals carry plan version, step, operation, server and expiry
  (workspace setting, default 72 h).
- Approving a destructive or cutover step requires typing the server name it runs on.
- Four eyes: a requester cannot approve their own request when another member can decide approvals.
  A workspace with a single decider can still operate (recorded in the audit log).
- Rejection requires a comment.
- Open blocking findings on the source, the target or the migration prevent the plan-wide approval.
- Any new plan version (regenerated or edited) invalidates every approval of earlier versions and
  marks them superseded; tiers cannot be edited. Destructive approvals are consumed when used.
- Approving resumes runs of that plan that were waiting for approval.

## Consequences
Safer defaults with a documented escape hatch for one-person teams.
