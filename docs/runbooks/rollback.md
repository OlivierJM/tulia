# Rolling back

Use it when anything goes wrong after go-live starts and before the migration is finished: the site misbehaves, monitoring
is red, or the go-live run fails part-way.

## What it does

The rollback approved with the plan runs these steps (Roll back panel → "Roll back now"):

1. Freeze deploys.
2. Maintenance mode on, then the scheduler off, on the **new** server.
3. Check for new writes: compares every table with the fingerprint taken just before the new server went
   live.
4. Move the static IP back to the old server.
5. Scheduler on, then maintenance off, on the **old** server. The scheduler is never on both servers;
   Tulia refuses to enable it while the other server still runs it.
6. Restore the previous CI host variable, deploy key and known_hosts; unfreeze deploys.
7. Verify the old server: Nginx, PHP-FPM and the site answering.

## Steps

1. On the migration page click **Roll back** (it stays at the top of the page until the migration is finished) and type the
   old server's name. A go-live still in progress is stopped first; if a step is mid-flight Tulia asks
   you to press Roll back again once it has stopped.
2. If the rollback approval is missing or used, the run waits in Approvals; an approver must approve it.
3. Watch the run. When it succeeds the page shows "Rolled back to <old server>".

## If the new server received writes

The page warns "The new server received writes after go-live" and names the tables. Users' changes made
on the new server are **not** on the old one. Before declaring the rollback done:

1. Keep the new server in maintenance mode (the rollback leaves it there) and do not delete it.
2. Export the changed rows from the named tables on the new server and apply them on the old one, or
   decide with the app owner that they can be dropped. Record the decision.

## Afterwards

- Going live again needs fresh go-live and rollback approvals (the earlier ones were used).
- Fix the cause, run another test deploy if code or configuration changed, then start the go-live again.
