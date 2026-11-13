# Tulia build progress
Current phase: 7 · Last verified: 2026-11-12T22:40Z · `pnpm verify`: passing

## Phase 0 — Foundation and tooling  ✅ (tag phase-0)
- [x] 0.1 Repository bootstrap
- [x] 0.2 setup / dev / verify / e2e scripts; dev Postgres compose
- [x] 0.3 Tulia CI workflow
- [x] 0.4 Brand and UI packages, app shell, empty Overview
- [x] 0.5 Dockerfile and production compose with healthchecks

## Phase 1 — Workspace, auth and fleet registry  ✅ (tag phase-1)
- [x] 1.1 Drizzle schema and envelope encryption
- [x] 1.2 Auth: setup token, owner, login/logout, sessions, roles, TOTP, rate limits, CSRF
- [x] 1.3 Servers CRUD, SSH keys, audit events
- [x] 1.4 Fake integrations, demo seed, `tulia` CLI
- [x] 1.5 UI: wizard, login, Fleet, Server detail, Settings, Audit log

## Phase 2 — SSH runner, discovery and drift  ✅ (tag phase-2)
- [x] 2.1 Operation framework and ssh2 runner with pinning
- [x] 2.2 SCAN_HOST_KEY, DISCOVER_*, SCAN_DRIFT; discovery parsers
- [x] 2.3 Report upload
- [x] 2.4 Bitnami source fixture container
- [x] 2.5 UI: Add server, Discovery tabs, Findings, Operations catalog

## Phase 3 — Compatibility, PHP policy and plans  ✅ (tag phase-3)
- [x] 3.1 Composer constraint parser
- [x] 3.2 PHP policy engine and daily fleet check
- [x] 3.3 Server profiles with Sekela staging seed
- [x] 3.4 Plan generator, plan versions, approvals service
- [x] 3.5 UI: Policies, compliance badges, New migration wizard, plan review, Approvals inbox

## Phase 4 — Backup and transfer  ✅ (tag phase-4)
- [x] 4.1 BACKUP_DATABASE, BACKUP_FILES, manifests
- [x] 4.2 VERIFY_BACKUP with scratch restore
- [x] 4.3 TRANSFER_ARTIFACT (resumable), TRANSFER_SECRET (in-memory)
- [x] 4.4 UI: Run view, backups list

## Phase 5 — Target provisioning  ✅ (tag phase-5)
- [x] 5.1 Provisioning operations
- [x] 5.2 Templates rendered and validated
- [x] 5.3 UI: Prepare target stage

## Phase 6 — Restore and permissions  ✅ (tag phase-6)
- [x] 6.1 RESTORE_DATABASE, RESTORE_RELEASE, APPLY_PERMISSIONS, HEALTH_CHECK
- [x] 6.2 `.env` builder

## Phase 7 — Pipeline kit and rehearsal gate  ✅ (tag phase-7)
- [x] 7.1 kits/laravel-release and generator
- [x] 7.2 SET_CI_TARGET, DISPATCH_REHEARSAL, rehearsal checks
- [x] 7.3 Cutover unlock rule
- [x] 7.4 UI: Rehearsal stage (kit change sets, typed-repo PR, live rehearsals and checks)

## Phase 8 — Cutover and rollback  ✅ (tag phase-8)
- [x] 8.1 Cutover workflow (G.9): MAINTENANCE_ON/OFF, FINAL_SYNC, INSTALL_TLS, MOVE_STATIC_IP, CHECK_NEW_WRITES, group approvals, pre-flight
- [x] 8.2 Rollback workflow and monitoring checks (HTTP, log errors, FPM, disk, certificate expiry), sign-off
- [x] 8.3 UI: Cutover stage (pre-flight, typed confirmation, persistent Roll back, sign-off)

## Phase 9 — Fleet operations and polish  ✅ (tag phase-9)
- [x] 9.1 Overview dashboard, notifications bell, CSV export of findings (audit CSV since Phase 1)
- [x] 9.2 Optional IPsec module (CONFIGURE/CHECK/DISABLE_IPSEC behind the profile's tunnels)
- [x] 9.3 Optional AI advisor (TULIA_AI_ADVISOR=1 + per-workspace switch; explains findings, read-only)
- [x] 9.4 README with install guide and screenshots, runbooks in docs/runbooks/, CHANGELOG v1.0.0, `tulia profile-import`

## Operator actions
- [ ] GATE 8: staging cutover from the UI, verify, rehearse the rollback, cut over again (then production); certbot issuance and the final normal CI deploy are checked here (ADR 0011)
- [ ] GATE 7: merge the kit's pipeline PR in Support-Education/sekela_backend, then run two real rehearsals on staging from the Rehearse stage
- [ ] GATE 5: launch a throwaway Lightsail Nginx instance, run Prepare target against it, confirm OS, default user, Nginx version (≥ 1.25.1 avoids ADR 0010's translation) and that ppa:ondrej/php offers PHP 8.3 ≥ 8.3.36 (open item H.1), then delete it
- [ ] GATE 2: register the real staging server, pin its host key, allowlist it, set TULIA_ALLOW_REMOTE=1 and run discovery from the UI (see Part F, Phase 2)

## Decisions
- [0001](docs/decisions/0001-biome-instead-of-eslint-prettier.md) Use Biome instead of ESLint + Prettier
- [0002](docs/decisions/0002-pnpm-run-setup.md) `pnpm run setup` because `pnpm setup` is a pnpm built-in
- [0003](docs/decisions/0003-toolchain-versions.md) Toolchain versions and source-first workspace packages
- [0004](docs/decisions/0004-single-image-supervisor.md) One image: tini + a Node supervisor running API and worker
- [0005](docs/decisions/0005-sessions-and-csrf.md) Server-side sessions, double-submit CSRF, Secure cookie only over https
- [0006](docs/decisions/0006-demo-mode-and-fakes.md) Demo mode, fake integrations and member passwords
- [0007](docs/decisions/0007-operation-engine.md) Operation engine: scripts on stdin, positional args, approvals at step start
- [0008](docs/decisions/0008-fake-executor-and-runner.md) Fake executor in demo mode; pg-boss runner with inline runner for tests
- [0009](docs/decisions/0009-approvals.md) Approvals: four eyes, typed confirmation, invalidation on edit
- [0010](docs/decisions/0010-nginx-http2-directive.md) `http2 on;` on Nginx older than 1.25.1
- [0011](docs/decisions/0011-cutover-and-rollback.md) Cutover and rollback approvals and workflows
- [0012](docs/decisions/0012-ipsec-module.md) Optional IPsec module
- [0013](docs/decisions/0013-ai-advisor.md) Optional AI advisor
- [0014](docs/decisions/0014-openrouter-advisor.md) AI advisor through OpenRouter

## Known issues
- Deleting a workspace is blocked by the append-only audit trigger (by design for v1; no delete-workspace feature).
- `fleet.int.test.ts` failed once during a full `pnpm verify` (ssh-key create answered 400, three tests in that file) and passed alone and on the next full run. The assertion now prints the response body; watch for a recurrence.
