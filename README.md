# Tulia

**Move and run your Lightsail fleet with confidence.**

Tulia is a fleet operations and migration platform for Laravel/PHP servers on AWS Lightsail. It
registers servers, discovers their real state read-only, flags setup issues and PHP security issues, and
plans, approves and runs migrations, with test deploys and a tested rollback, through a catalog of
typed, audited operations. Its first job is moving the Sekela backend from Bitnami to clean Nginx +
PHP-FPM servers.

> **Where it comes from.** Tulia was built for, and first tested on, the migration of the
> [sekela.app](https://sekela.app) backend to new Lightsail servers. It is not tied to Sekela: any
> Laravel/PHP app on a server in AWS Lightsail can be scanned, planned and migrated, described by its
> own server profile. The one Sekela-shaped part is the `laravel-release` kit, which updates a deploy
> pipeline like Sekela's; other pipelines get warnings until they have a kit. Support for other apps,
> pipelines and providers can be added; see [Extending Tulia](#extending-tulia).

![Overview](docs/screenshots/overview-light.png)

## What it does

- **Servers** — every server with its status, PHP version against the security policy, open issues and
  last scan. Adding a server confirms its identity (its SSH host key) before anything runs.
- **Scan and issues** — read-only scripts report the OS, PHP, Nginx, database, release layout,
  scheduler and deploy pipeline. Setup checks and the PHP policy (patch floors, end-of-life branches) turn
  that into issues with evidence. Secrets are redacted before anything is stored.
- **Migrations** — a plan generated from the old server's scan and the new server's profile, grouped into stages
  (Set up new server → Restore → Test deploys → Go live → Monitor), each step with a tier and a "why".
- **PHP versions** — each server lists its installed PHP branches and which one the `php` command
  runs; making one the default or removing one is an approved server action, followed by a rescan.
- **Database backups** — back up a server's MySQL or MariaDB database on demand as an approved server
  action, verified by a scratch restore; owners and admins can download the dump.
- **Approvals** — read-only steps need none; reversible steps one approval per plan version; each
  step that replaces data its own approval with the server name typed; the go-live and the rollback one each.
  Editing a plan invalidates its approvals. Someone other than the requester approves.
- **Test deploys** — real CI deploys to the new server through the app repository's pipeline (the
  deploy script updates from the `laravel-release` kit), checked after each run. Go-live unlocks after two pass.
- **Go-live and rollback** — maintenance mode, final backup and sync, TLS, scheduler switch (never on
  both servers), static IP move and CI switch, with a readiness checklist and a Roll back button that
  stays until the migration is finished.
- **Audit** — every operation, approval and change is an append-only audit event, exportable as CSV.

| Migration | Approvals |
|---|---|
| ![Migration](docs/screenshots/migration-light.png) | ![Approvals](docs/screenshots/approvals-light.png) |
| **Servers** | **Server** |
| ![Servers](docs/screenshots/servers-light.png) | ![Server](docs/screenshots/server-light.png) |

Dark mode screenshots are in [`docs/screenshots/`](docs/screenshots/).

## Install

You need Docker with Compose v2 and about 1 GB of free memory. Tulia runs as one container next to
Postgres.

```bash
git clone <this repository> tulia && cd tulia
docker compose -f deploy/docker-compose.yml up -d
```

Then get the one-time setup link and open it:

```bash
docker compose -f deploy/docker-compose.yml logs tulia | grep -A1 "first-run setup"
```

The wizard creates the owner account and workspace (two-factor authentication is offered), then connects
AWS and GitHub and adds your first server; those steps can be skipped and done later from Settings, where
Slack is connected too. The link works once. If you lost it before finishing, print a new one:

```bash
docker compose -f deploy/docker-compose.yml exec tulia tulia setup-link
```

To look around first, start with the demo workspace (a simulated fleet with a migration mid-run; nothing
touches real infrastructure):

```bash
TULIA_DEMO=1 TULIA_FAKE_INTEGRATIONS=1 docker compose -f deploy/docker-compose.yml up -d
```

### Configuration

Every setting is optional. Put them in `deploy/.env` (Compose reads it) or the environment. The full
list with comments is in [`.env.example`](.env.example).

| Setting | Default | What it does |
|---|---|---|
| `TULIA_PUBLIC_URL` | `http://localhost:8080` | The URL people use; appears in setup links, emails and Slack |
| `TULIA_PORT` | `8080` | Port published on the host |
| `POSTGRES_PASSWORD` | `tulia` | Password of the bundled Postgres; change it for any shared host |
| `TULIA_ALLOW_REMOTE` | `0` | `1` lets operations reach real servers and AWS. Servers must also be listed under Allowed servers |
| `TULIA_SMTP_URL` / `TULIA_SMTP_FROM` | unset | Email notifications |
| `TULIA_DEMO` / `TULIA_FAKE_INTEGRATIONS` | `0` | Demo workspace and simulated AWS/GitHub/servers |
| `TULIA_AI_ADVISOR` + `OPENROUTER_API_KEY` | `0` | Optional advisor that explains issues, using any model on OpenRouter ([ADR 0014](docs/decisions/0014-openrouter-advisor.md)) |
| `TULIA_AI_MODEL` | `openrouter/auto` | Default advisor model; each workspace can pick another in Settings |

### Connecting AWS, GitHub and Slack

Settings → Connections. Tulia needs:

- **AWS**: an IAM user limited to the Lightsail actions Tulia uses. The exact policy is shown on the
  connection form and in `packages/integrations/src/lightsail.ts` (`lightsailIamPolicy`).
- **GitHub**: a fine-grained token for the app repository with Actions (read/write), Variables and
  Secrets (read/write), Contents, Pull requests and Workflows (read/write). Workflows is needed
  because the deploy pull request changes files in `.github/workflows`.
- **Slack**: an incoming webhook URL for your operations channel.

Credentials are encrypted with the instance master key and never shown again.

### Safety model

- Nothing touches a real server or AWS unless `TULIA_ALLOW_REMOTE=1` **and** the host is on the
  workspace's Allowed servers (Settings → Workspace).
- SSH refuses servers whose identity is not confirmed; you compare the host key fingerprint when you add the server.
- Operations are fixed, versioned scripts with typed inputs (Operations page); there is no way to run an
  arbitrary command. Each run records the script hash and an input hash.
- Secrets are never logged, stored in plain text, or returned by the API. Output is redacted as it streams.

### Deploying to Railway

`.railway/railway.ts` describes the Railway project as code: Postgres, the `tulia` service built from
`deploy/Dockerfile`, the `/readyz` health check and the `/data` volume. Variable values stay in Railway
(`preserve()`). After changing it, run `railway config plan`, then `railway config apply`. To set up a
new project by hand instead:

1. Add a Postgres database and a service from this repository, with the Dockerfile path set to
   `deploy/Dockerfile` and the health check path to `/readyz`.
2. Attach a volume to the service at `/data` (it holds the master key; back it up).
3. Set `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `TULIA_PUBLIC_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}`
   and `RAILWAY_RUN_UID=0`. Railway volumes are root-owned, so the container starts as root, hands
   `/data` to the `tulia` user and drops root before Tulia starts.
4. Generate a domain, deploy, and find the setup link in the deploy logs (`first-run setup`).

Two Railway limits to check first. A Railway service has no fixed outbound IP unless you are on the
Pro plan and turn on static outbound IPs, so a server whose SSH port only accepts certain addresses
cannot be reached until you allow that IP. And outbound SMTP is blocked below the Pro plan, so email
notifications need Pro (Slack works on any plan).

### Backups and upgrades

Back up two things: the Postgres database and the `tulia-data` volume, which holds the **master key**.
Without the master key, stored credentials and secrets cannot be decrypted. See
[the install and upgrade runbook](docs/runbooks/install-and-upgrade.md).

To upgrade, pull or build the new image and run `docker compose up -d`; migrations run on start.

## Extending Tulia

Tulia started with one app (Sekela) on one provider (AWS Lightsail). The parts specific to them are
kept in a few separate places, so support for other apps and servers can be added there:

| To support… | Add | Code needed |
|---|---|---|
| Another server or app on Lightsail | A server profile (YAML in `policies/profiles/`, loaded with `tulia profile-import`): region, blueprint, bundle, PHP version, database, layout, CI repository | No |
| Different setup or PHP rules | Rules in `policies/` (`drift-rules.yaml`, `php.yaml`) | No |
| Another deploy pipeline | A kit in `kits/`, like `kits/laravel-release`, that turns the app repository's deploy files into the pull requests Tulia proposes | Yes |
| Another hosting provider | An integration next to `packages/integrations/src/lightsail.ts` that implements the same client interface (instances, static IPs, firewall, host keys), with a fake for tests | Yes |
| A new kind of server change | An operation in `packages/ops/src/catalog/` with its script in `packages/ops/scripts/` (typed input, tier, audit) | Yes |

There is no plug-in loader yet: kits, integrations and operations are added in this repository and
ship with the next release.

## Runbooks

- [Install, back up and upgrade Tulia](docs/runbooks/install-and-upgrade.md)
- [Register a real server (GATE 2)](docs/runbooks/register-a-server.md)
- [Staging go-live (GATE 8)](docs/runbooks/staging-go-live.md)
- [Production go-live](docs/runbooks/production-go-live.md)
- [Rolling back](docs/runbooks/rollback.md)

## Development

Requires Node 24, pnpm 10 and Docker (Postgres and the integration-test containers).

```bash
pnpm run setup   # checks tools, installs deps and git hooks, starts Postgres, migrates, seeds the demo
pnpm dev         # api + worker + web with hot reload on http://localhost:5173
pnpm verify      # lint, typecheck, unit + integration tests (containers), build
pnpm e2e         # Playwright + axe against the demo workspace
```

The dev demo signs in with `demo@tulia.local` / `tulia-demo-password`.

Repository layout: `apps/` (api, worker, web, cli), `packages/` (db, ops, analyzers, integrations,
shared, ui), `kits/laravel-release`, `policies/` (setup checks in drift-rules.yaml, PHP policy, profiles), `templates/`
(Nginx, PHP-FPM, sudoers, cron, logrotate, IPsec), `tests/` (E2E and container fixtures).

## Documentation

- [Build plan](docs/BUILD_PLAN.md) and [progress](PROGRESS.md)
- [Decisions](docs/decisions/)
- [Changelog](CHANGELOG.md)
