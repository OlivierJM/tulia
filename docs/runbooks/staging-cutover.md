# Staging cutover (GATE 8)

Moves `testapi.sekela.app` from the Bitnami server to the new Nginx server by moving the static IP. DNS does
not change. Follow it once, then [rehearse the rollback](rollback.md), then cut over again.

## Before the day

- The migration has passed Prepare target, Restore and two rehearsals on the **current** plan version
  (the Rehearsals panel says "2 of 2 passed: cutover is unlocked").
- The kit's pipeline pull request is merged in `sekela_backend` (GATE 7).
- Agree a window with the app owner and announce it in `#devops`. Expect a few minutes of maintenance mode.
- Check that someone other than you can approve.

## Approvals

In Approvals, request and get approved (each needs the server name typed):

| Approval | Covers | Type |
|---|---|---|
| Cut over to the new server | freeze deploys, maintenance on, scheduler off on the old server, final sync, scheduler on and maintenance off on the new one, static IP, CI switch, unfreeze | the new server's name |
| Restore the final dump | replacing the rehearsal database with the final dump | the new server's name |
| Roll back to the old server | the whole rollback, so it can start at once | the old server's name |

If the plan was regenerated, these approvals are void and must be requested again.

## Pre-flight

On the migration page the Cut over stage shows the pre-flight checklist. Every line must be green:
two rehearsals, PHP policy on the new server, backup verified, health check, cutover approved, rollback
approved, and the team notified (Slack or email configured). "Start cutover" stays disabled until then.

## Run it

1. Click **Start cutover** and type the new server's name. The run view opens and streams each step.
2. Watch for: maintenance mode on the old server, the final backup verifying, "Copied N new or changed
   files", "Nginx serves testapi.sekela.app with …", "Moved 35.158.230.232 from … to …".
3. When the run succeeds, the page shows "Live on <new server>" with the **Roll back** button.

If a step fails the run stops there; nothing after it ran. Read the step's error, then either retry the
run (the cutover approval covers a retry of the same run) or [roll back](rollback.md).

## After cutover

1. Open the site and log in as a normal user. Check an upload and a page that uses the database.
2. Push a small change to `sekela_backend` and confirm the normal deploy goes to the new server
   (`STAGING_HOST` now holds the static IP and the new host key is in known_hosts).
3. Start **Monitor**: HTTP, error lines in the Laravel log, PHP-FPM, disk and certificate expiry.
4. The certificate copied from Bitnami keeps HTTPS working. The certbot step in the plan issues a fresh
   one with `certbot --webroot` and enables renewal; check `certbot certificates` on the new server.

## Sign-off

When the owner is happy with the agreed monitoring window, click **Sign off** and type the migration name.
Roll back disappears. Then, by hand:

- Snapshot the old server, then stop it (keep the snapshot until production is done).
- Delete the `.env.save*` and `.env\` copies on the old server's snapshot if it is ever restarted.
- Remove the Lightsail default key from the CI secrets.
- Disable telnet/inetd on any server still running it.
