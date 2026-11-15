# Production go-live

The same flow as [staging](staging-go-live.md), with production's own facts. Start only after staging has
gone live, rolled back once, gone live again and been finished.

## Differences from staging

| | Staging | Production |
|---|---|---|
| Static IP | 35.158.230.232 | 3.77.248.246 (confirm in Lightsail) |
| Profile | `sekela-staging` | `sekela-production`, created from it after scanning production (open item H.2) |
| CI host variable | `STAGING_HOST` | the production workflow's host variable (set in the profile's `ci` section) |
| Window | any time | agreed with the app owner, outside business hours, with someone on call |

## Steps

1. [Register](register-a-server.md) the production Bitnami server and run a scan. Compare its issues
   with staging's; resolve or accept any new ones.
2. Create the production profile. v1.0 has no profile editor in the UI: copy
   `policies/profiles/sekela-staging.yaml` to `sekela-production.yaml`, change the name, domain, static IP
   and its name, bundle and CI settings, then import it (it is validated first; nothing is saved if it is
   not valid):
   ```bash
   docker compose -f deploy/docker-compose.yml exec -T tulia tulia profile-import --workspace <slug> - < sekela-production.yaml
   ```
   The workspace slug is on Settings → Workspace. Importing the same name again adds a new version.
   Size the bundle for at least 7 days of app backups until they move to object storage (open item H.3).
3. New migration → source: the production server, target: a new server from the production profile.
   Review the plan, request approvals.
4. Set up new server, Restore, then two test deploys with the production pipeline.
5. Announce the window, then follow the staging runbook from **Approvals** onwards.
6. Keep the old server stopped-but-intact (snapshot first) until the owner agrees and the migration is finished.

## Rollback

Identical to staging: [Rolling back](rollback.md). Production rollback after users have written data
needs the reconciliation step there; plan who will do it before the window.
