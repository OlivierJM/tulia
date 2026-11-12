# Keelson — Build Plan for Claude Code

> **Keelson** is a fleet operations and migration platform for Laravel/PHP servers on AWS Lightsail.
> First job: migrate the Sekela backend (staging, then production) from Bitnami Lightsail instances
> to clean Lightsail Nginx instances without breaking the existing GitHub Actions deployment.
> Long-term: register, audit, patch and migrate every Lightsail server the team runs.

Version 2 · 12 Nov 2026 · This file is the complete specification. It is written so that Claude Code can
build the whole product from an empty repository in one session, and pick up exactly where it stopped
if the session is cut short.

---

## Part A — How to run this plan

### A.1 For the human operator

1. Unzip `keelson-starter.zip` into an empty directory and run `git init` there. It contains:
   - `docs/BUILD_PLAN.md` (this file)
   - `tools/discover/keelson-discover.sh` (the read-only discovery script already used on staging)
   - `tests/fixtures/sekela-deployment/` (the app's real `prepare.sh`, `deploy.sh`, four hooks and the
     staging workflow, taken from the staging server on 12 Nov 2026; no secrets)
2. Set your git identity in that repo (`git config user.name`, `git config user.email`).
3. Start Claude Code in that directory and send exactly:

   > Read `docs/BUILD_PLAN.md` completely, then follow Part A.2 (Execution protocol). Build Keelson.

4. If the session ends early, start a new session in the same directory and send the **same message**.
   The protocol makes it resume from the last checkpoint.

### A.2 Execution protocol (Claude Code: follow this exactly)

**At the start of every session**

1. Read this whole file.
2. If `PROGRESS.md` does not exist, you are starting fresh: begin with Phase 0, item 0.1.
3. If it exists, run `git status`, `git log --oneline -25` and `git tag -l 'phase-*'`, then read `PROGRESS.md`.
   - Resume at the first unchecked item of the first incomplete phase.
   - If the working tree is dirty, the previous session stopped mid-item. Inspect the diff, finish that
     item (or revert it with `git checkout -- .` if it is unusable), run `pnpm verify`, then commit.
   - If `pnpm verify` fails on a clean tree, fixing it is the first task, before any new work.
4. Never redo a phase that has a `phase-N` tag unless `PROGRESS.md` lists a regression against it.

**While working**

- Work through the phases in order. Inside a phase, work through items in order.
- After each item: run the relevant tests, tick the item in `PROGRESS.md`, and make a **checkpoint commit**
  (`chore(progress): …` is fine for small items, or a proper `feat`/`fix` commit). Never leave more than
  one item uncommitted. Small, frequent commits are what make resuming cheap.
- At the end of each phase: run `pnpm verify` (lint, typecheck, unit and integration tests, build),
  update `PROGRESS.md`, make the **phase commit**, and tag it `phase-N`.
- Record every non-obvious decision in `docs/decisions/NNNN-title.md` (short ADR: context, decision,
  consequences) and link it from `PROGRESS.md`.
- Use non-interactive commands only (`--yes`, `CI=1`, no prompts, no watch modes, no dev servers left
  running). Long-running processes started for tests must be stopped before the commit.
- Do not stop to ask questions. When something is ambiguous, choose the safest reasonable option,
  write an ADR, and continue. If an item is blocked by something only the operator can provide (real AWS
  credentials, a real server), mark it `[BLOCKED: reason]` in `PROGRESS.md`, add the needed action under
  **Operator actions**, and continue with the next item that does not depend on it.
- **GATES** in Part F are operator actions on real infrastructure. Do not wait at a gate: build and test
  everything against local containers and demo data, record the gate's steps under **Operator actions**,
  and continue.
- Never contact real servers, AWS or GitHub during the build. All integrations have fakes (Part E.9).

**`PROGRESS.md` format** (create it in item 0.1 and keep it current)

```markdown
# Keelson build progress
Current phase: 3 · Last verified: 2026-11-12T14:03Z · `pnpm verify`: passing

## Phase 0 — Foundation and tooling  ✅ (tag phase-0)
- [x] 0.1 Repository bootstrap
...
## Phase 3 — Compatibility, PHP policy and plans  ⏳
- [x] 3.1 Composer constraint parser
- [ ] 3.2 PHP policy engine   ← next
...
## Operator actions
- [ ] GATE 2: run discovery against the staging server (see Part F, Phase 2)
## Decisions
- 0001 Use Biome instead of ESLint + Prettier
## Known issues
- (none)
```

### A.3 Commit rules

- Conventional Commits: `type(scope): summary` in the imperative mood, ≤ 72 characters, with a body
  explaining *why* when it isn't obvious. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `build`,
  `ci`, `chore`. Scopes: `api`, `web`, `worker`, `ops`, `shared`, `db`, `kits`, `infra`, `progress`.
- Phase commits: `feat(phase-N): <phase name> complete` with a body listing what was delivered, then
  `git tag -a phase-N -m "<phase name>"`.
- **No AI attribution of any kind.** Commit messages and PR descriptions must not contain
  `Co-Authored-By`, `Generated with`, `Claude`, session links or similar trailers. Commits are authored
  by the configured git user only. Enforce it two ways in item 0.1:
  1. `.claude/settings.json` in the repo:
     ```json
     { "attribution": { "commit": "", "pr": "" } }
     ```
  2. A `commit-msg` hook in `.githooks/commit-msg` that rejects any message matching
     `/^(co-authored-by|generated with|claude-session):/im` or containing "Generated with Claude",
     installed via `git config core.hooksPath .githooks` (also run by `pnpm setup`).
- Never use `--no-verify`. Never rewrite pushed history. Never squash phase commits.

---

## Part B — Product

### B.1 Name and vocabulary

The product is **Keelson** (the structural beam that holds a ship together). Use it consistently:
repository `keelson`, package scope `@keelson/*`, CLI `keelson`, env prefix `KEELSON_`, Docker image
`keelson`, cookie prefix `keelson_`. Put the product name, tagline and logo in one place
(`packages/brand`) so a rename is a one-file change. Do not use "Lightsail" or "AWS" in the product name,
logo or domain; describe them as integrations.

Tagline: **"Move and run your Lightsail fleet with confidence."**

Domain vocabulary (use these exact terms in code, API, UI and docs):

| Term | Meaning |
|---|---|
| Workspace | The tenant: a team and its connections (internally `organization`) |
| Server | One registered machine (Lightsail instance) with a pinned SSH host key |
| Fleet | All servers in a workspace |
| Server profile | Versioned, validated description of how a server should be built (runtime, layout, users, limits) |
| Discovery | A read-only snapshot of a server's real state |
| Finding | One issue from discovery, drift scan, compatibility or policy checks, with severity |
| Migration | A project to move one app from a source server to a target server |
| Plan | A versioned, ordered list of operations for a migration |
| Operation | An allowlisted, typed, audited action with a fixed script (e.g. `INSTALL_PHP`) |
| Run | One execution of a plan or a single operation, with steps and live logs |
| Approval | A recorded human decision, bound to a plan version, operation, server and expiry |
| Rehearsal | A real CI deploy to the target server before cutover |
| Cutover | Moving live traffic (static IP) to the target server |
| Policy | A rule set evaluated across the fleet (e.g. the PHP security policy) |
| Kit | A versioned bundle of templates for an app's repo (e.g. the Laravel release-pipeline kit) |

Naming conventions: TypeScript `camelCase`/`PascalCase`; database `snake_case`, plural tables;
REST paths `/api/v1/kebab-case`; operation IDs `SCREAMING_SNAKE_CASE`; UI copy in sentence case.

### B.2 Goal and scope

Build a working, polished product that can:

1. Register Lightsail servers and pin their host keys.
2. Discover a server read-only, and flag drift, compatibility and PHP security findings.
3. Plan, approve and run a migration from a Bitnami Laravel server to a Lightsail Nginx server, keeping the
   app's release layout (`releases/N`, `current`, shared `.env` and `storage`) and its GitHub Actions
   deployment working.
4. Prove the target with two real CI deploys (rehearsals) before cutover.
5. Cut over by moving the static IP, with a rehearsed rollback.
6. Keep checking every server in the fleet against policies afterwards.

Out of scope for v1: autonomous AI actions, application code refactoring, framework upgrades,
multi-cloud, a resident agent on servers, Temporal, billing.

### B.3 Safety rules (non-negotiable)

1. No arbitrary command execution. Remote work only through the operation catalog (Part E.5). Inputs are
   validated with Zod and passed as positional arguments; never interpolated into shell strings.
2. Never log, store or return secrets (`.env` values, private keys, DB passwords, `APP_KEY`, TLS keys, PSKs).
   Redact before persisting. Secrets move between servers in memory or encrypted, never in plain files.
3. Refuse SSH to any server whose host key is not pinned.
4. Every operation run writes an audit event: actor, operation ID, script SHA-256, input hash, target, result.
5. Approval tiers: read-only needs none; additive needs one approval per plan version; destructive and
   cutover need an individual approval each. Editing a plan invalidates its approvals. Approvals expire.
6. Real infrastructure is only touched when `KEELSON_ALLOW_REMOTE=1` and the host is in the workspace's
   allowlist. The build never touches real infrastructure.

---

## Part C — Easy setup (a requirement, not an afterthought)

Target experience: **one command, one URL, a guided wizard.**

### C.1 Production install

```bash
curl -fsSLO https://<your-host>/keelson/docker-compose.yml   # or copy from the repo
docker compose up -d
# open http://localhost:8080 → first-run wizard
```

- `docker-compose.yml` runs two services: `keelson` (API, worker and web in one image, separate
  processes under a tiny supervisor such as `tini` + Node cluster, or two containers from the same image)
  and `postgres` (PostgreSQL 17, named volume). No other dependencies.
- On first boot the container generates `KEELSON_MASTER_KEY` and a session secret if absent, stores them
  in the data volume (mode 600), and prints a one-time setup URL with a token to the logs.
- Configuration is optional env vars with safe defaults; `.env.example` documents each one in one line.
- `GET /healthz` (liveness) and `GET /readyz` (DB and migrations) for the container healthcheck.
- Migrations run automatically on start, inside a transaction, with an advisory lock.

### C.2 First-run wizard (in the web app)

1. **Create workspace and owner account** (name, email, password; TOTP enrollment offered).
2. **Connect AWS**: paste an access key for a dedicated IAM user. The page shows the exact least-privilege
   IAM policy JSON with a copy button (Lightsail read, static IP attach/detach, instance create, firewall,
   snapshots). "Test connection" lists regions and instances.
3. **Connect GitHub** (optional): fine-grained token scoped to chosen repos with Actions, Variables,
   Secrets read/write and Pull requests. "Test connection" lists the repos.
4. **Add your first server**: pick a Lightsail instance from the list (or enter host and port), Keelson
   fetches the host key and shows its fingerprint for confirmation, then asks for an SSH private key
   (stored encrypted) and runs discovery. Alternative path: **upload a report** from `keelson-discover.sh`
   for servers Keelson cannot reach yet.
5. Land on the Fleet page with the first server's findings.

Every step can be skipped and finished later from Settings. A **demo workspace** (seeded fake fleet with
findings, a migration mid-run, pending approvals) can be created from the wizard or with
`KEELSON_DEMO=1`, for evaluation and sales demos.

### C.3 Developer setup

```bash
pnpm setup      # checks Node 24 LTS + pnpm + Docker, installs deps, sets git hooks, starts Postgres, migrates, seeds demo
pnpm dev        # api + worker + web with hot reload
pnpm verify     # lint + typecheck + unit + integration + build (what CI runs)
pnpm e2e        # Playwright against the demo workspace
```

`keelson doctor` (CLI, also shown in Settings → System) checks DB, migrations, master key, AWS and GitHub
connections, clock skew, and disk space, and prints fixes.

---

## Part D — Product experience (frontend)

The UI must look and feel like a modern, commercial product: calm, fast, obvious. Treat it as a primary
deliverable in every phase, not a final polish step.

### D.1 Design principles

1. **One primary action per screen.** The next safe step is always visible and labelled in plain words
   ("Run discovery", "Review plan", "Approve cutover").
2. **Show state, not jargon.** Every status uses the same vocabulary and colour everywhere:
   `Healthy` (green), `Needs attention` (amber), `Blocked` (red), `Unknown` (grey), `Running` (blue).
3. **Explain risk before action.** Every additive, destructive or cutover action opens a review panel:
   what will change, on which server, whether it can be undone, what backup exists, who must approve.
   Destructive and cutover actions require typing the server name.
4. **Progressive disclosure.** Summaries first; raw output, scripts and JSON one click away.
5. **Never a dead end.** Every empty state explains what it is for and offers the action that fills it.
   Every error says what happened, what was not changed, and what to do next.

### D.2 Visual system

- Tailwind CSS v4 + shadcn/ui (Radix primitives) + lucide icons. Font: Inter (UI) and JetBrains Mono
  (logs, code). 4-px spacing grid, 8-px radius, subtle borders over heavy shadows.
- Design tokens in `packages/ui/tokens.css`: neutral slate base, one brand accent (deep teal), semantic
  status colours (above). Light and dark themes, following the OS by default, switchable.
- Density: comfortable by default, compact toggle for tables.
- Motion: 150–200 ms ease-out for panels and toasts only; respect `prefers-reduced-motion`.
- Brand: simple geometric logo mark (keel profile) as an SVG component in `packages/brand`, favicon,
  and a short product name in the sidebar.

### D.3 Information architecture

Left sidebar (collapsible) + top bar with workspace switcher, global search / command palette (⌘K /
Ctrl K), notifications bell (pending approvals, failed runs) and user menu.

| Page | Purpose and key elements |
|---|---|
| **Overview** | Fleet health at a glance: servers by status, open findings by severity, PHP policy compliance, active migrations, pending approvals, recent runs. Each tile links to a filtered list |
| **Fleet** | Table of servers: name, region, OS, PHP version with policy badge, last discovery, findings count, tags. Filters, search, bulk "Run discovery". "Add server" primary button |
| **Server detail** | Header with status, IP, region, host-key fingerprint. Tabs: Summary (key facts cards), Findings, Discovery (grouped sections: System, PHP, Web server, Database, App, Release layout, Scheduled jobs, Security), Runs, Profile, Activity |
| **Migrations** | List with stage progress bars. "New migration" opens a wizard |
| **Migration detail** | A horizontal stage tracker (Discover → Plan → Prepare target → Restore → Rehearse → Cut over → Monitor) with the current stage expanded: its checklist, findings, the plan version, approvals, and the next action |
| **Run view** | Live timeline of steps (status icon, duration, retry count), streaming log panel with search and copy, "what was changed" summary, cancel / retry / rollback buttons where allowed. Reconnects automatically (SSE) |
| **Approvals** | Inbox of pending approvals with the review panel (D.1 #3), plan diff since the last approved version, approve / reject with a comment. Works well on a phone |
| **Operations** | Read-only catalog: each operation's purpose, tier, inputs, script (with hash), and recent runs. Builds trust and helps sales |
| **Policies** | PHP security policy (branches, patch floors, last updated), drift rules; per-server compliance |
| **Audit log** | Filterable, exportable (CSV) event list |
| **Settings** | Workspace, Members and roles, Connections (AWS, GitHub), SSH keys, Secrets (names only), Notifications (email/Slack webhook), System (doctor checks, version) |

### D.4 Key flows to get exactly right

1. **Add server** (≤ 3 steps): choose instance → confirm host key fingerprint → add key and discover.
2. **New migration wizard**: pick source → pick or create target (create uses a profile and shows
   estimated monthly cost from the chosen bundle) → choose app profile/kit → review generated plan →
   request approval. Inline validation, back/next, progress indicator, draft auto-saved.
3. **Review and approve a plan**: grouped steps by stage, tier badges, "why this step" tooltips sourced
   from findings, total approvals needed, one button to request them.
4. **Rehearsal**: shows the GitHub run live (status, link), then the verification checklist
   (current release, FPM reload, permissions, DB is the clone). Two green rehearsals unlock cutover.
5. **Cutover**: a pre-flight checklist that must be all green, a countdown-free "Start cutover" with typed
   confirmation, a live run view, and a large, always-visible "Roll back" button until sign-off.

### D.5 Quality bar

- Responsive from 1440 px down to 768 px; the Approvals page and run view also usable at 390 px.
- Accessibility: WCAG 2.2 AA, full keyboard navigation, visible focus, labelled controls, colour never the
  only signal. `@axe-core/playwright` runs on every page in CI with zero serious violations.
- Performance: route-level code splitting; first load of the app shell under 200 kB gzipped JS; tables
  virtualised above 200 rows; skeleton loaders instead of spinners for page loads.
- Copy: plain English, sentence case, no internal codes in headings; operation IDs appear only in
  secondary text. Dates relative with absolute on hover; all times shown in the user's time zone.
- Toasts for completed background actions; optimistic updates only for harmless changes.
- Playwright E2E covers: first-run wizard, add server (fake), discovery view, new migration wizard,
  approve plan, run view streaming, rollback button visibility, dark mode. Store screenshots of each main
  page in `docs/screenshots/` at the end of each phase that changed the UI (used in the README).

---

## Part E — Architecture

### E.1 Stack

Use the latest stable versions at build time, pinned by the lockfile.

| Concern | Choice |
|---|---|
| Runtime | Node.js 24 LTS, pnpm workspaces, TypeScript `strict` everywhere |
| Lint and format | Biome (lint + format), plus `tsc --noEmit` |
| API | Fastify, `fastify-type-provider-zod`, `@fastify/swagger` (OpenAPI generated from Zod, served at `/api/docs`), pino logs, `@fastify/cookie` sessions, argon2id passwords, TOTP |
| Database | PostgreSQL 17, Drizzle ORM + Drizzle Kit migrations, `pg` |
| Jobs | `pg-boss` behind a `WorkflowRunner` interface; explicit, persisted state machine per run |
| Remote execution | `ssh2` (exec + SFTP), host-key pinning, keepalive, per-operation timeouts |
| AWS | `@aws-sdk/client-lightsail` v3 |
| GitHub | Octokit, `libsodium-wrappers` for Actions secret encryption |
| Secrets at rest | Envelope encryption with `KEELSON_MASTER_KEY` (libsodium secretbox); pluggable backend for AWS Secrets Manager later |
| Web | React 19, Vite, TanStack Router + Query, Tailwind v4, shadcn/ui, lucide, Recharts (sparingly), SSE |
| Tests | Vitest, Testcontainers (Postgres, MariaDB, Ubuntu+sshd, Nginx), Playwright + axe |
| Repo CI | GitHub Actions workflow for Keelson itself: `pnpm verify` + `pnpm e2e` on push and PR |

### E.2 Repository layout

```
keelson/
  apps/
    api/          Fastify API, auth, SSE, OpenAPI
    worker/       pg-boss worker: runs, operations, schedules (fleet checks)
    web/          React app
    cli/          `keelson` CLI: init, doctor, migrate, seed-demo, create-admin
  packages/
    shared/       Zod schemas: API types, profiles, plans, operation I/O, findings
    db/           Drizzle schema, migrations, seed (demo workspace)
    ops/          Operation catalog, ssh runner, versioned scripts in ops/scripts/*.sh
    analyzers/    Discovery parsers, drift scanner, compatibility engine, PHP policy
    integrations/ AWS Lightsail, GitHub, notifications — each with a fake implementation
    ui/           Design tokens, shadcn components, shared UI patterns
    brand/        Name, tagline, logo, colours
  kits/
    laravel-release/  Templates for an app repo: hooks, rehearsal workflow, patches (Part G.6)
  policies/       php.yaml, drift-rules.yaml, approval-tiers.yaml
  templates/      nginx, php-fpm pool, php.ini, sudoers, cron, logrotate, ipsec (Part G)
  tools/discover/ keelson-discover.sh (standalone read-only discovery; reports can be uploaded)
  deploy/         Dockerfile, docker-compose.yml, docker-compose.dev.yml
  docs/           BUILD_PLAN.md, README assets, decisions/, runbooks/, screenshots/
  tests/          integration/, e2e/, fixtures/ (sample Laravel release layout, real hook files, discovery reports)
  PROGRESS.md  README.md  CHANGELOG.md  LICENSE  .env.example
```

### E.3 Data model (Drizzle; all tables have `id` uuid, `created_at`, `updated_at`; workspace-scoped)

- `workspaces`, `users`, `memberships` (role: `owner`, `admin`, `operator`, `approver`, `auditor`), `sessions`
- `connections` (kind: `aws` | `github` | `slack`; encrypted credentials reference)
- `secrets` (name, encrypted value, version; values never returned by the API)
- `ssh_keys` (name, public key, encrypted private key, fingerprint)
- `servers` (name, provider, region, availability zone, instance name, blueprint, public IP, static IP name,
  OS family, pinned host-key fingerprint, ssh user, ssh key id, tags, status). **No project foreign key.**
- `server_profiles` (name, version, JSON validated by the shared schema), `profile_assignments`
- `discoveries` (server, version, sanitized JSON, source: `ssh` | `upload`), `findings` (source, rule,
  severity, server, message, evidence, status)
- `migrations` (name, source server, target server, profile, kit, stage, status)
- `plans` (migration, version, steps JSON, status, created_by), `approvals` (plan version, operation,
  server, tier, decided_by, decision, comment, expires_at)
- `runs` (plan version or single operation, state, started/finished), `run_steps` (operation, status,
  attempt, script hash, input hash, redacted output, timings)
- `backups` (manifest JSON, checksums, location, verified_at), `rehearsals` (GitHub run id, result, checks)
- `audit_events` (actor, action, target, metadata, ip, at) — append-only

### E.4 API

REST under `/api/v1`, Zod-validated, OpenAPI at `/api/docs`. Cursor pagination. Errors as
`{ error: { code, message, details } }`. SSE at `/api/v1/runs/:id/events` with `Last-Event-ID` resume.
CSRF protection for cookie sessions; rate-limited login; secure, `HttpOnly`, `SameSite=Lax` cookies.

### E.5 Operation catalog

Each operation is a module in `packages/ops` with: ID, title, description (shown in the UI), tier,
Zod input and output, timeout, allowed paths, required privilege (`user` | `sudo-allowlisted` | `root`),
idempotency key, rollback operation (if any), and a versioned script in `packages/ops/scripts/`.

| Operation | Tier | Purpose |
|---|---|---|
| `SCAN_HOST_KEY` | read | Fetch host key, show fingerprint, pin on confirmation; render known_hosts line for CI |
| `DISCOVER_SERVER` | read | OS, resources, disk, users/groups, services, listening ports, firewall, SSH config |
| `DISCOVER_RUNTIME` | read | PHP versions, extensions, ini values, FPM pools; Nginx (`nginx -T`, sanitized); database engine and sizes |
| `DISCOVER_APP` | read | Release layout, Laravel/Composer facts, `.env` key names and allowlisted values, scheduler, queues, storage and upload sizes |
| `DISCOVER_PIPELINE` | read | Deploy hooks (content + hash), authorized key fingerprints, sudoers, cron, Supervisor |
| `SCAN_DRIFT` | read | Rules from `policies/drift-rules.yaml` over hooks, cron, `.env` values (key names only in output) and `config/*.php` |
| `CHECK_PHP_POLICY` | read | Installed PHP vs policy; fail closed when the version cannot be compared |
| `CHECK_COMPATIBILITY` | read | Composer constraints vs the target PHP; required extensions vs target profile |
| `CREATE_INSTANCE` | additive | Lightsail instance from blueprint and bundle, tags, firewall (22, 80, 443) |
| `PROVISION_BASE` | additive | Updates, `acl`, `unattended-upgrades`, `fail2ban`, `ufw`, `certbot`, SSH hardening, timezone, swap if RAM < 2 GB, remove blueprint extras not in the profile (e.g. phpMyAdmin) |
| `INSTALL_PHP` | additive | `ppa:ondrej/php`, `php<ver>-fpm`, CLI and profile extensions, ini and pool templates; re-runs `CHECK_PHP_POLICY` |
| `INSTALL_DATABASE` | additive | MariaDB at the profile version; app database and least-privilege app user |
| `CREATE_DEPLOY_USER` | additive | `deploy` user in the web group, its own authorized key, base directory `2775` |
| `WRITE_SUDOERS` | additive | Render from the profile allowlist, `visudo -cf`, install atomically (0440) |
| `WRITE_NGINX_SITE` | additive | Render, back up previous file, `nginx -t`, reload, automatic revert on failure |
| `INSTALL_SCHEDULER` | additive | Cron entry for the deploy user, installed **disabled** |
| `ENABLE_SCHEDULER` / `DISABLE_SCHEDULER` | cutover | Toggle the cron entry on one server |
| `WRITE_LOGROTATE` | additive | Rotation for `storage/logs/*.log` |
| `BACKUP_DATABASE` | additive | `mariadb-dump --single-transaction --routines --triggers --events`, checksum |
| `BACKUP_FILES` | additive | tar of `public/uploads` and `storage/app` (excluding `storage/app/backups`), checksum |
| `VERIFY_BACKUP` | read | SHA-256, `tar -tzf`, file counts, restore test into a scratch database |
| `TRANSFER_ARTIFACT` | additive | Source → worker → target streaming, checksum, resumable; no plaintext copy kept on the worker |
| `TRANSFER_SECRET` | additive | Move `.env`, TLS key or PSK in memory from source to target with the given mode and owner |
| `RESTORE_DATABASE` | destructive | Into a named target database; never a live database without its own approval |
| `RESTORE_RELEASE` | additive | `releases/1` with `public/uploads`, `.env` and `storage` symlinks, `current` symlink (Part G.5) |
| `APPLY_PERMISSIONS` | additive | Ownership `deploy:www-data`, `2775` dirs, `664` files, default ACLs, `.env` `640` |
| `HEALTH_CHECK` | read | Services, `artisan about` as `www-data`, HTTPS check via `--resolve` to the target IP, DB connectivity, hook prerequisites (Part G.4) |
| `FREEZE_DEPLOYS` / `UNFREEZE_DEPLOYS` | cutover | Disable/enable the app's deploy workflow (or set a repo variable the deploy job checks) |
| `SET_CI_TARGET` | additive | Update the repo's deploy variables (host, SSH user, base directory, PHP binary) and the SSH key and known_hosts secrets via GitHub API; keeps the previous values for rollback |
| `DISPATCH_REHEARSAL` | additive | Dispatch the rehearsal workflow, follow the run, then run the rehearsal checks |
| `MAINTENANCE_ON` / `MAINTENANCE_OFF` | cutover | `artisan down` / `artisan up` on one server |
| `FINAL_SYNC` | cutover | rsync delta of `public/uploads` and `storage/app` (excluding `backups`) |
| `INSTALL_TLS` | additive | Install transferred certificate; later `certbot --webroot` issuance and switch |
| `MOVE_STATIC_IP` | cutover | Detach the named static IP from source, attach to target, verify |
| `CONFIGURE_IPSEC` / `CHECK_IPSEC` / `DISABLE_IPSEC` | additive / read / additive | Optional tunnel module (Part G.8); not used in the Sekela migration |
| `ROLLBACK_*` | cutover | Inverse of each step that has one |

Drift rules (data, extensible): `/opt/bitnami`, `ctlscript`, `bitnami.php-fpm`, user `daemon`, bare `php`
inside `php -r` where `$php_executable` is available, `StrictHostKeyChecking no`, `chmod -R 777`, sudo
calls not in the allowlist, empty `ssh_known_hosts`, `.env` values containing `/opt/bitnami`,
`APP_DEBUG=true` on a non-local environment, duplicate `.env` keys, app DB user `root`.

### E.6 PHP security policy (`policies/php.yaml`, enforced in code)

Facts as of 12 Nov 2026: on 21 Oct 2026 PHP released 8.5.12, 8.4.27, 8.3.36 and 8.2.35 fixing two
critical unauthenticated RCEs (CVE-2026-109618, CVE-2026-109619, CVSS 9.2); updating is the only fix.
PHP 8.1 is end of life; 8.2 reaches end of life on 31 Dec 2026. 8.4.28, 8.5.13 and 8.6.0 are due 19 Nov 2026.

| Rule | Value |
|---|---|
| Allowed branches | 8.3 (security support to 31 Dec 2027), 8.4, 8.5. Never 8.2 or older, x.0 releases, or RCs |
| Patch floors | 8.3 ≥ 8.3.36 · 8.4 ≥ 8.4.27 · 8.5 ≥ 8.5.12 (policy file is data; updated without code changes) |
| Package source | `ppa:ondrej/php` on Ubuntu (distro builds backport fixes under old version strings, so a version gate cannot verify them). Unknown or uncomparable version = below floor |
| SAPI | PHP-FPM behind Nginx only |
| Updates | `unattended-upgrades` includes the PPA origin; FPM restarted after PHP upgrades |
| Fleet check | `CHECK_PHP_POLICY` daily on every server; non-compliance raises a finding and a notification |

Sekela targets **PHP 8.3**: Laravel 10 supports up to 8.3, and the locked `lcobucci/jwt` 5.3.0 caps at 8.3.
Moving to Laravel 11/12 with PHP 8.4 is separate follow-up work.

### E.7 Workflow engine

A run is a persisted state machine: `queued → running → (waiting_approval | paused) → succeeded | failed |
cancelled | rolled_back`. Each step records attempts and is idempotent (idempotency key per step).
On worker restart, runs resume from the last committed step. Retries never repeat a destructive step
without a fresh approval.

### E.8 Notifications

Email (SMTP) and Slack incoming webhook: approval requested, run failed, rehearsal result, cutover started
/ finished / rolled back, policy non-compliance. The Sekela team uses Slack channel `#devops`.

### E.9 Fakes for development and tests

`packages/integrations` ships a fake Lightsail (in-memory instances, static IPs, firewall), a fake GitHub
(workflows, runs that succeed or fail on command, variables, secrets), and a fake notifier. The demo
workspace and all E2E tests use fakes. Integration tests for SSH operations use Testcontainers images:
an Ubuntu 24.04 image with sshd (target) and a Debian 11 image laid out like the Bitnami source
(fixture under `tests/fixtures/bitnami-source/`, built from the real facts in Part G).

---

## Part F — Phases

Each phase lists items (tick them in `PROGRESS.md`), UI deliverables, and acceptance criteria. A phase is
done when its acceptance tests pass in `pnpm verify` / `pnpm e2e`, `PROGRESS.md` is updated, the phase
commit is made and the `phase-N` tag exists.

### Phase 0 — Foundation and tooling
- 0.1 Repo bootstrap: pnpm workspace, TypeScript strict, Biome, `.editorconfig`, `.gitignore`,
  `.claude/settings.json` and `.githooks/commit-msg` (Part A.3), `PROGRESS.md`, `README.md` skeleton,
  `LICENSE` (proprietary placeholder), `CHANGELOG.md`.
- 0.2 `pnpm setup`, `pnpm dev`, `pnpm verify`, `pnpm e2e` scripts; Docker Compose for Postgres (dev).
- 0.3 Keelson's own CI workflow (`.github/workflows/ci.yml`).
- 0.4 `packages/brand` and `packages/ui`: tokens, themes, base components, app shell (sidebar, top bar,
  command palette stub), empty Overview page.
- 0.5 Dockerfile (multi-stage, non-root user) and production `docker-compose.yml` with healthchecks.
- Acceptance: `pnpm verify` passes on a clean clone; the commit hook rejects a message containing
  `Co-Authored-By`; the app shell renders in light and dark mode; `docker compose up` serves `/healthz`.

### Phase 1 — Workspace, auth and fleet registry
- 1.1 Drizzle schema for workspaces, users, memberships, sessions, servers, ssh_keys, secrets, connections,
  audit_events; master-key envelope encryption.
- 1.2 Auth: first-run setup token, owner creation, login/logout, sessions, roles, TOTP, rate limits, CSRF.
- 1.3 Servers CRUD, SSH keys (encrypted), audit events for every mutation.
- 1.4 Fake integrations and demo workspace seed; `keelson` CLI (`init`, `doctor`, `create-admin`, `seed-demo`).
- 1.5 UI: first-run wizard (C.2, with fake AWS/GitHub when in demo), login, Fleet table, Server detail
  shell, Settings (members, connections, SSH keys), Audit log.
- Acceptance: wizard creates the owner; a server can be added in the fake; every action appears in the
  audit log; secrets never appear in API responses (test); axe passes on all pages.

### Phase 2 — SSH runner, discovery and drift
- 2.1 Operation framework (E.5 fields, script hashing, timeouts, audit) and `ssh2` runner with pinning.
- 2.2 `SCAN_HOST_KEY`, `DISCOVER_*`, `SCAN_DRIFT`; discovery parsers in `packages/analyzers`.
- 2.3 Report upload: parse `keelson-discover.sh` output into a discovery record.
- 2.4 Test fixtures: Bitnami source container built from Part G.1 facts, using the real deployment files
  in `tests/fixtures/sekela-deployment/` (keep those files byte-for-byte; the kit in G.6 patches copies).
- 2.5 UI: Add server flow (D.4 #1), Discovery tabs, Findings list with severity filters, Operations catalog page.
- Acceptance: discovery of the fixture source finds the release layout, PHP 8.1, MariaDB, the scheduler,
  and the drift items (Bitnami paths, `chmod -R 777`, `StrictHostKeyChecking no`, `APP_DEBUG=true`,
  root DB user); a test asserts no fixture secret appears anywhere in stored data or logs.
- **GATE 2 (operator)**: register the real staging server and run discovery from the UI.

### Phase 3 — Compatibility, PHP policy and plans
- 3.1 Composer constraint parser (composer.json + composer.lock, including `config.platform`).
- 3.2 PHP policy engine (E.6) and daily fleet check job.
- 3.3 Server profiles (schema, versioning, validation) with the Sekela staging profile (G.2) as seed data.
- 3.4 Plan generator: from source discovery + target profile + kit → ordered steps with tiers; plan
  versions; approvals service with tiers and expiry; edits invalidate approvals.
- 3.5 UI: Policies page, compliance badges in the Fleet table, New migration wizard (D.4 #2), plan review
  and approval request (D.4 #3), Approvals inbox.
- Acceptance: PHP 8.1, 8.2, 8.3.35 and 8.4.26 are rejected; 8.3.36 and 8.4.27 pass; the Sekela fixture
  yields "target 8.3" with the reason; a blocked finding prevents plan approval; editing a plan
  invalidates its approvals.

### Phase 4 — Backup and transfer
- 4.1 `BACKUP_DATABASE`, `BACKUP_FILES` (excludes `storage/app/backups`), manifests with SHA-256.
- 4.2 `VERIFY_BACKUP` including scratch-database restore.
- 4.3 `TRANSFER_ARTIFACT` (resumable) and `TRANSFER_SECRET` (in-memory).
- 4.4 UI: Run view (live steps, logs, retry, cancel) shared by all later phases; backups list on the migration.
- Acceptance: transfer killed mid-way resumes; a corrupted file fails verification; the source is
  untouched (checksums before/after); no plaintext secret on the worker's disk.

### Phase 5 — Target provisioning
- 5.1 `CREATE_INSTANCE` (fake + real client), `PROVISION_BASE`, `INSTALL_PHP`, `INSTALL_DATABASE`,
  `CREATE_DEPLOY_USER`, `WRITE_SUDOERS`, `WRITE_NGINX_SITE`, `INSTALL_SCHEDULER` (disabled), `WRITE_LOGROTATE`.
- 5.2 Templates in Part G rendered from the profile, each validated (`nginx -t`, `visudo -cf`, `php-fpm -t`).
- 5.3 UI: "Prepare target" stage with checklist and estimated monthly cost.
- Acceptance (container target): PHP at or above the floor, `nginx -t` passes, FPM serves a test page,
  password SSH disabled, ufw allows only 22/80/443, sudoers contains only the allowlist.
- **GATE 5 (operator)**: launch a throwaway Lightsail Nginx instance, run Phase 5 against it, confirm
  the OS, default user and PPA availability (open item H.1), then delete it.

### Phase 6 — Restore and permissions
- 6.1 `RESTORE_DATABASE` (into the target's app database), `RESTORE_RELEASE`, `APPLY_PERMISSIONS`, `HEALTH_CHECK`.
- 6.2 `.env` builder for the target (G.7): applies the documented edits, never shows values in the UI.
- Acceptance (containers): `artisan about` works as `www-data`; the homepage answers via `--resolve`;
  `storage` is writable by both `deploy` and `www-data`; all four hook prerequisites pass.

### Phase 7 — Pipeline kit and rehearsal gate
- 7.1 `kits/laravel-release`: the patches and workflow in Part G.6, plus a generator that opens a pull
  request on the app repo (with approval) or downloads a patch.
- 7.2 `SET_CI_TARGET`, `DISPATCH_REHEARSAL` and rehearsal checks (current → newest release, FPM reloaded,
  release count, permissions, `.env` database is the target's).
- 7.3 Cutover unlock rule: two successful rehearsals on the current plan version.
- 7.4 UI: Rehearsal stage (D.4 #4).
- Acceptance (fake GitHub + container target running the real `prepare.sh`/`deploy.sh` and hooks from
  fixtures): two rehearsals pass; the first-deploy path and the previous-release path both work;
  cutover stays locked after one rehearsal.
- **GATE 7 (operator)**: merge the kit PR in `sekela_backend`, run two real rehearsals on staging.

### Phase 8 — Cutover and rollback
- 8.1 Cutover workflow exactly as Part G.9, each step an operation with its approval tier.
- 8.2 Rollback workflow (G.9) and post-cutover monitoring checks (HTTP, logs error rate, FPM, disk, cert expiry).
- 8.3 UI: Cutover stage (D.4 #5) with pre-flight checklist, typed confirmation, persistent Roll back button.
- Acceptance (fakes + containers): cutover moves the fake static IP and enables the scheduler only on the
  target; rollback restores the source; the scheduler is never enabled on both at once (test).
- **GATE 8 (operator)**: staging cutover, verify, rehearse rollback, cut over again. Then production.

### Phase 9 — Fleet operations and polish
- 9.1 Overview dashboard (D.3), notifications (E.8), CSV export of audit log and findings.
- 9.2 Optional IPsec module (G.8) behind the profile's `tunnels` list.
- 9.3 Optional AI advisor behind a feature flag: sanitized input, Zod-validated output, read-only, never
  executes anything. The product must be complete without it.
- 9.4 README with screenshots, install guide, operator runbooks (`docs/runbooks/`), `CHANGELOG.md` v1.0.0.
- Acceptance: full E2E suite and axe pass; README install steps work on a clean machine; `phase-9` tagged.

---

## Part G — Sekela specifics (facts from discovery, 12 Nov 2026)

### G.1 Source server facts (staging; production is the same setup, larger)

| Area | Fact |
|---|---|
| Server | Lightsail eu-central-1a, 453 MB RAM, 2 vCPU, 20 GB disk (6.4 GB free), Debian 11 Bitnami, static IP 35.158.230.232, domain `testapi.sekela.app` |
| App | Laravel 10.50.4, PHP 8.1.18, `laravel/tinker` 2.11.1 in `require`, `config.platform.php` = 8.1.0 |
| Layout | Base `/opt/bitnami/nginx/html`, `releases/<N>` (numeric, 5 kept), `current` → `releases/1113`, `.env` and `storage` in the base dir (no `shared/`), owner `bitnami`, group `daemon`, ACLs present |
| Web/PHP | Nginx 1.23.4 (Bitnami), PHP-FPM socket `/opt/bitnami/php/var/run/www.sock`, `fastcgi_read_timeout 300`, upload limit effectively 40 MB, `memory_limit` 128M, web user `daemon` |
| Database | Local MariaDB 10.11.2, `sekela`, 36 MB, 153 InnoDB tables, utf8mb4_unicode_ci, no routines/triggers/events/views; app connects as `root@'%'` |
| Background | Queue `sync`; sessions `database`; cache `file`; mail via Gmail SMTP; scheduler cron (`bitnami`) every minute running a closure, `backup:create` every 8 h and `backup:cleanup` weekly |
| Storage | `storage/app/backups` 5.1 GB (not migrated); `public/uploads` 148 MB (copied into each release) |
| SSL | Let's Encrypt via lego, expires 12 Jan 2027 |
| Access | Only the Lightsail default key pair is authorized (root and `bitnami`, full sudo) — the CI key is root-equivalent |
| Not migrated | Supervisor configs (unused), `/home/bitnami/backup_script.sh`, `temp-folder/`, `releases/894`, `.env.save*`, the file named `.env\`, phpMyAdmin, Varnish, telnet/inetd, IPsec configs |

Production: static IP 3.77.248.246; run `keelson-discover.sh` (or Keelson discovery) for its sizes and domain.

### G.2 Target server profile (staging)

```yaml
name: sekela-staging
osFamily: ubuntu                # confirm at GATE 5 (H.1)
instance:
  region: eu-central-1
  availabilityZone: eu-central-1a
  blueprint: nginx              # Lightsail-vendor Nginx blueprint, not Bitnami
  bundle: '>= 2 GB RAM, ~60 GB SSD, dual-stack'
  staticIp: 35.158.230.232      # must move to the target at cutover
  domain: testapi.sekela.app
ssh: { user: deploy, port: 22 }
layout: { baseDirectory: /var/www/sekela, keepReleases: 5, releaseNaming: numeric }
runtime:
  phpVersion: '8.3'
  phpExecutable: php8.3
  fpmService: php8.3-fpm
  fpmSocket: /run/php/php8.3-fpm.sock
  webUser: www-data
  deployGroup: www-data
  phpIni: { memory_limit: 128M, upload_max_filesize: 40M, post_max_size: 40M, max_execution_time: 300 }
  extensions: [fpm, cli, mysql, mbstring, xml, curl, gd, zip, bcmath, intl, gmp, soap, sqlite3]
database: { engine: mariadb, version: '10.11', name: sekela, appUser: sekela_app }
scheduler: { user: deploy, enabledOnlyAfterCutover: true }
sudoAllowlist:
  - /usr/bin/systemctl reload php8.3-fpm
  - /usr/bin/systemctl reload nginx
ci:
  repo: Support-Education/sekela_backend
  hostVariable: STAGING_HOST
  knownHostsSecret: TEST_SSH_KNOWN_HOSTS
  sshKeySecret: TEST_SSH_KEY     # replaced by a new key for the deploy user
  slackChannel: '#devops'
tunnels: []                       # optional IPsec module (G.8)
```

Validation: `baseDirectory` has no trailing slash and does not end in `/current`; PHP version passes the policy.

### G.3 Templates

**Nginx site** (`templates/nginx/laravel-site.conf.hbs`):

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name {{domain}};
    location ^~ /.well-known/acme-challenge/ { root /var/www/letsencrypt; try_files $uri =404; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name {{domain}};

    ssl_certificate     {{certPath}};
    ssl_certificate_key {{keyPath}};
    ssl_protocols TLSv1.2 TLSv1.3;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    server_tokens off;

    root {{baseDirectory}}/current/public;
    index index.php;
    client_max_body_size {{uploadLimit}};
    gzip on;
    gzip_types text/plain text/css application/javascript application/json text/xml application/xml+rss;

    location / { try_files $uri $uri/ /index.php?$query_string; }
    location ~* ^/uploads/.*\.php$ { deny all; }

    location ~ \.php$ {
        include fastcgi_params;
        fastcgi_pass unix:{{fpmSocket}};
        fastcgi_index index.php;
        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;
        fastcgi_param DOCUMENT_ROOT   $realpath_root;
        fastcgi_read_timeout 300;
    }

    location ~ /\.(?!well-known) { deny all; }
}
```

`$realpath_root` is required: `current` is a symlink that changes on every deploy.

**PHP-FPM pool**: user/group `www-data`, `listen.owner`/`listen.group` `www-data`, `pm = dynamic` sized
from RAM (≈ 60 MB per child, leave 40 % for MariaDB and the OS), `request_terminate_timeout = 300`.
**php.ini** (FPM and CLI): `expose_php=Off`, `display_errors=Off`, `log_errors=On`, profile limits,
`opcache.validate_timestamps=1`, `opcache.revalidate_path=0`, `date.timezone=UTC`.
**Sudoers** `/etc/sudoers.d/deploy` from `sudoAllowlist`, mode 0440. **Cron** for `deploy`:
`* * * * * cd {{baseDirectory}}/current && {{phpExecutable}} artisan schedule:run >> storage/logs/scheduler.log 2>&1`
(installed commented out until `ENABLE_SCHEDULER`). **Logrotate** for `storage/logs/*.log`, weekly, 8 kept,
`copytruncate`, owner `deploy www-data`.

### G.4 Hook prerequisites (from the app's `set-file-permissions.sh`)

The deploy fails unless: `acl` is installed; the deploy user is in the web user's group; the web user is
in exactly one group; Laravel's `filesystems.php` sets `0775` dir permissions on `local` and `public`
disks (true today). The hook only fixes `storage` permissions when `storage` has no files, so
`APPLY_PERMISSIONS` must fix restored storage explicitly. The web user is detected from running processes,
so PHP-FPM must be running as `www-data` before any deploy.

### G.5 Restore order

`.env` (640) → `storage` (with permissions) → `releases/1` (with `public/uploads`, symlinks to `.env` and
`storage`) → `current` symlink → Nginx → first CI deploy. Never create `deployment-currently-running`.

### G.6 Laravel release-pipeline kit (changes to `sekela_backend`)

These are the only app-repo changes. They must keep working against the Bitnami server until cutover.

1. **`.github/deployment/hooks/flush-opcache.sh`** — before the HTTP flush, try reloading FPM:
   ```bash
   fpm_service=$(systemctl list-units --type=service --no-legend 'php*-fpm.service' 2>/dev/null \
     | awk '{sub(/\.service$/,"",$1); print $1}' | head -n1)
   if [[ -n "$fpm_service" ]] && sudo -n systemctl reload "$fpm_service" 2>/dev/null; then
       echo "✅ Reloaded $fpm_service to flush OPCache."
       has_flushed_opcache=true
   elif curl "$app_url/$opcache_reset_script_file_name" --silent --show-error --fail --retry 5 --max-time 5 --retry-max-time 60; then
       has_flushed_opcache=true
   else
       echo "::warning::HTTP flush failed. A CLI reset does not flush PHP-FPM."
       "$php_executable" -r 'if(function_exists("opcache_reset")) opcache_reset();'
       has_flushed_opcache=true
   fi
   ```
2. **`.github/deployment/deploy.sh`** — guard the uploads copy (it aborts under `-e` when there is no
   previous release or no uploads):
   ```bash
   if [[ -n "${previous_release_directory_path:-}" && -d "$previous_release_directory_path/public/uploads" ]]; then
       cp -r "$previous_release_directory_path/public/uploads" "$current_directory_path/public/"
       chmod -R 777 "$current_directory_path/public/uploads/"
   fi
   ```
   (Removing `chmod 777` and moving uploads to a shared directory is tracked as separate work.)
3. **CI PHP 8.3** — `setup-php` `8.1` → `8.3` in every workflow; `composer.json` `config.platform.php`
   `8.1.0` → `8.3`. Merge only when the target is ready (the Bitnami box stays on 8.1).
4. **`.github/workflows/deploy-rehearsal.yml`** — `workflow_dispatch`, same build job, deploy step with
   `base_directory: /var/www/sekela`, `ssh_user: deploy`, `ssh_host: ${{ vars.REHEARSAL_HOST }}`,
   `php_executable: php8.3`, `private_ssh_key: ${{ secrets.DEPLOY_SSH_KEY }}`,
   `ssh_known_hosts: ${{ secrets.REHEARSAL_KNOWN_HOSTS }}`; its own Slack message.
5. **Deploy job** — add `concurrency: { group: deploy-staging, cancel-in-progress: false }` and a check of
   `vars.DEPLOY_FROZEN` so `FREEZE_DEPLOYS` can pause it. Move every server-specific value out of the
   workflow file into repository variables, so cutover is a variable change, not a commit:
   `ssh_host` → `vars.STAGING_HOST`, `ssh_user` → `vars.STAGING_SSH_USER`, `base_directory` →
   `vars.STAGING_BASE_DIR`, `php_executable` → `vars.STAGING_PHP`. Seed them with today's Bitnami values
   (`35.158.230.232`, `bitnami`, `/opt/bitnami/nginx/html/`, `php`) so the merge changes nothing.
6. The rehearsal `.env` points at the target's own database (restored copy) because `before-activation.sh`
   runs `migrate --force` and `db:seed --force` on every deploy.

### G.7 `.env` for the target (built by Keelson, values never displayed)

From the source `.env`: `APP_DEBUG=false`; remove the duplicate `SESSION_DRIVER` and `SESSION_LIFETIME`
lines, keeping the first values (`database`, `120`), which are in effect today; trim the leading space in
`DB_DATABASE`; set `DB_USERNAME`/`DB_PASSWORD` to the new `sekela_app` user; keep `APP_KEY` unchanged;
mode `640 deploy:www-data`. Report every change by key name in the run log.

### G.8 Optional IPsec module (built in Phase 9, not used in this migration)

Both Bitnami servers carry strongSwan IKEv2 configs to CBE, but no tunnel is up and production never
calls CBE Birr. Reference values (archive them with the source discovery; PSKs into Keelson secrets):

| | Staging | Production |
|---|---|---|
| Our identity | 35.158.230.232 | 3.77.248.246 |
| CBE peer | 197.156.127.97 | 197.156.127.98 |
| CBE hosts | 172.30.113.10, .11, .12, .20 | 172.31.113.10, .11, .12 |
| Inner address | 192.168.60.2/32 via SNAT | 192.168.60.2/32 |
| Known faults | NAT rules use production's 172.31 subnet; `api.cbebirr.com` unmapped | No NAT rules; `api.cbebirr.com` unmapped |

Profile field `tunnels: [{ name, peer, identity (default: static IP), innerAddress, remoteHosts,
pskSecret, hostMappings, enabled }]`. `CONFIGURE_IPSEC` installs `strongswan` + `strongswan-starter`,
renders `ipsec.conf` and `/etc/ipsec.secrets` (600), one SNAT rule for exactly the remote hosts
(persisted with netfilter-persistent, no duplicates), a managed `/etc/hosts` block, and UDP 500/4500 in the
Lightsail firewall for the peer only. `CHECK_IPSEC` checks SAs, name resolution and TCP reachability.
`DISABLE_IPSEC` removes all of it.

### G.9 Cutover and rollback runbook (implemented as workflows)

Pre-flight (all green): two rehearsals passed on the current plan version; PHP policy passes on the target;
final backup verified; target health check green; rollback plan approved; Slack notified.

1. Approve cutover (individual approval, typed server name).
2. `FREEZE_DEPLOYS`.
3. `MAINTENANCE_ON` and `DISABLE_SCHEDULER` on the source. The scheduler must never run on both servers.
4. `BACKUP_DATABASE` on source → `VERIFY_BACKUP` → `RESTORE_DATABASE` on target (36 MB on staging).
5. `FINAL_SYNC` of `public/uploads` and `storage/app` (excluding `backups`).
6. `TRANSFER_SECRET` + `INSTALL_TLS` with the current certificate (lego files under
   `/opt/bitnami/letsencrypt/certificates/`), reload Nginx.
7. `ENABLE_SCHEDULER` and `MAINTENANCE_OFF` on the target.
8. `MOVE_STATIC_IP` (35.158.230.232) from source to target. DNS does not change.
9. `SET_CI_TARGET` (host variable and the new known_hosts line; the host key changed even though the IP did not),
   `UNFREEZE_DEPLOYS`, then one normal CI deploy as the final check.
10. `INSTALL_TLS` step 2: certbot `--webroot` issuance, switch Nginx to the certbot paths, enable the certbot timer.
11. Monitor for the agreed window; keep the source stopped-but-intact until the owner signs off.

Rollback: `MAINTENANCE_ON` and `DISABLE_SCHEDULER` on the target; record whether new writes happened;
`MOVE_STATIC_IP` back; `ENABLE_SCHEDULER` and `MAINTENANCE_OFF` on the source; restore the previous CI
host variable and known_hosts; verify. If new writes happened, reconcile data before declaring success.

After sign-off (operator): snapshot and stop the source; delete `.env.save*` and `.env\`; remove the
Lightsail default key from CI secrets; disable telnet/inetd on any server still running it.

---

## Part H — Open items (do not block the build)

1. Lightsail Nginx blueprint: OS, default SSH user, what is preinstalled (AWS docs say PHP, MariaDB and
   phpMyAdmin, with a password in `~/application_credentials` and web root `/usr/share/nginx/html`), and
   whether `ppa:ondrej/php` offers PHP 8.3 ≥ 8.3.36 for it. Resolved at GATE 5. If it is not Ubuntu, or the
   bundled stack cannot be cleanly replaced, use the Ubuntu 24.04 OS-only blueprint and install Nginx with
   `PROVISION_BASE` (write an ADR).
2. Production discovery (sizes, domain) before its profile is created.
3. App backups (`backup:create`) should write to S3 or Lightsail object storage; until then size the target
   disk for 7 days of backups.

## Part I — Definition of done

1. `docker compose up -d` + the wizard gets a new user from nothing to a discovered server in under 10 minutes.
2. All phases tagged `phase-0` … `phase-9`; `pnpm verify` and `pnpm e2e` pass; axe reports no serious issues.
3. Against fakes and containers, the full Sekela migration runs end to end: discovery → plan → approvals →
   provisioning → restore → two rehearsals → cutover → rollback → cutover.
4. No secrets in the database (except encrypted), logs, run output, audit events or reports (tested).
5. No commit in the history contains AI attribution trailers.
6. README with screenshots, install guide, and runbooks for staging and production cutover.
