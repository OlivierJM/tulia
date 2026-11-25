# 0011 Cutover and rollback approvals and workflows

- Status: accepted · 2026-11-12

## Context
Part G.9 starts the cutover with one approval ("Approve cutover, individual approval, typed server
name"), while Part B.3 and the first plan version required an individual approval for every cutover-tier
step (eleven for Sekela). The rollback must be able to start at once during an incident, and G.9 lists
"rollback plan approved" in the pre-flight. Rollback also has to "record whether new writes happened".

## Decision
- **Group approvals.** Cutover-tier steps whose key starts with `cutover.` or `rollback.` are covered by
  one approval per group (`stepKey` `cutover` / `rollback`), with the target's (cutover) or source's
  (rollback) name typed. Destructive steps inside them (the final database restore) still need their own
  approval. The first run that uses a group approval records itself (`approvals.consumed_run_id`); every
  step of that run, including a retry, is covered, and another run needs a fresh approval.
- **Rollback lives in the plan** as a `rollback` section, approved with the plan before cutover and run
  only on demand (`POST /migrations/:id/rollback`). Starting it cancels a cutover still queued or waiting;
  a cutover mid-step is asked to stop and the user presses Roll back again once it has.
- **Pre-flight** (two rehearsals, PHP policy on the target, verified backup, target health check, cutover
  and rollback approved) gates `Start cutover`, which also needs the new server's name typed. A
  notification channel (Slack or email) is on the list as a recommendation but does not block it.
- **New writes**: `CHECK_NEW_WRITES` records a `CHECKSUM TABLE` fingerprint per table just before the new
  server goes live and compares it during rollback, naming the changed tables. Reconciling them stays a
  human task.
- **Checks before the IP moves**: `CHECK_ROW_COUNTS` records an exact `COUNT(*)` per table on the old
  server right after the final dump (it is in maintenance, scheduler off) and, after the restore,
  fails go-live if a table is missing, extra or has a different count on the new server. Row counts
  are used instead of `CHECKSUM TABLE` because checksums differ between MariaDB/MySQL versions and row
  formats, which would stop a correct migration. A `HEALTH_CHECK` (scope `full`) then runs after
  `MAINTENANCE_OFF` on the new server and before `MOVE_STATIC_IP`; a failure leaves the IP on the old
  server, and a rollback puts the old server back in service.
- **Scheduler**: `ENABLE_SCHEDULER` refuses to run while the other server of the migration has an active
  `schedule:run` entry, so the order in the plan is enforced on the servers too.
- **Static IP**: servers addressed by their public IP follow the IP when it moves; the pinned host key
  belongs to the instance and does not change.
- G.9 step 9's "one normal CI deploy as the final check" is left to the operator (the profile does not
  name a dispatchable production workflow); the monitor stage and sign-off card list it with the other
  manual follow-ups.

## Consequences
Five approvals for a Sekela migration instead of fifteen. Cutting over again after a rollback needs the
cutover and rollback approvals requested again. Certbot issuance is not exercised against containers (no
ACME server in tests); it runs only at GATE 8.
