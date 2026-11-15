# Install, back up and upgrade Tulia

## Install

1. On a host with Docker and Compose v2, clone the repository and set at least a Postgres password:
   ```bash
   cp .env.example deploy/.env      # then edit POSTGRES_PASSWORD and TULIA_PUBLIC_URL
   docker compose -f deploy/docker-compose.yml up -d
   ```
2. Print the one-time setup link and open it:
   ```bash
   docker compose -f deploy/docker-compose.yml logs tulia | grep -A1 "first-run setup"
   ```
   Lost it? `docker compose -f deploy/docker-compose.yml exec tulia tulia setup-link` prints a new one.
3. In the wizard, create the owner account and turn on two-factor authentication.
4. Check the instance: `docker compose -f deploy/docker-compose.yml exec tulia tulia doctor`.
   Every line should be ✓ except "Remote operations", which stays off until
   [a server is registered](register-a-server.md).

Put Tulia behind HTTPS (a reverse proxy or load balancer) before anyone else uses it, and set
`TULIA_PUBLIC_URL` to that address.

## What to back up

| What | Where | Why |
|---|---|---|
| Database | the `tulia-pg` volume (Postgres) | Servers, plans, approvals, runs, audit log, encrypted secrets |
| Data directory | the `tulia-data` volume (`/data`) | **The master key** and the session secret |

Without the master key the encrypted secrets, SSH keys and connection credentials in the database cannot
be read. Keep the two backups together but store the data directory somewhere access-controlled.

```bash
# Database
docker compose -f deploy/docker-compose.yml exec -T postgres pg_dump -U tulia -Fc tulia > tulia-$(date +%F).dump
# Data directory (master key)
docker run --rm -v tulia_tulia-data:/data -v "$PWD":/backup alpine tar czf /backup/tulia-data-$(date +%F).tgz -C /data .
```

## Restore

1. Stop Tulia: `docker compose -f deploy/docker-compose.yml stop tulia`.
2. Restore the data directory into the `tulia-data` volume, then the database with
   `pg_restore --clean -U tulia -d tulia`.
3. Start Tulia and run `tulia doctor`; "Master key: Encrypts and decrypts" confirms the pair matches.

## Upgrade

1. Take both backups.
2. Pull or build the new image, then `docker compose -f deploy/docker-compose.yml up -d`. Database
   migrations run on start under a lock; the worker waits for them.
3. Run `tulia doctor` and read `CHANGELOG.md` for anything that needs action.

Runs that were in progress resume or fail cleanly; nothing re-runs a step that replaces data without a new
approval.
