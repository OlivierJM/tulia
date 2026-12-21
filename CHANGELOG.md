# Changelog

All notable changes to Tulia are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning.

## [Unreleased]

### Added
- Database backups on a server: "Back up database" on the server page (one approval) dumps the app's
  MySQL or MariaDB database, refusing if the disk is too full, and verifies the dump with a checksum and
  a scratch restore. Dumps stay on the server. Owners and admins (`backups.download`) can download a
  verified dump, streamed over SSH without a copy on Tulia; each download is audited.
- PHP versions on a server: the server page lists the PHP branches installed, which one the `php`
  command runs, which PHP-FPM serves the site and what the policy says about each. "Make default"
  (one approval) points the `php` command at an allowed branch and blocks the others in apt;
  "Remove" (its own approval, server name typed) purges a branch, and refuses while the `php`
  command or nginx uses it or if it would remove anything that is not PHP. Each runs as a server
  action: a one-step plan on that server with the usual approval rules, then a rescan. Plans can
  now belong to a server instead of a migration.

### Fixed
- Go-live no longer turns on the Laravel scheduler on the new server when it was off on the old one
  (no active `schedule:run` in its crontabs). The plan keeps it installed but off, says so, and leaves
  out the matching rollback step. Turning on scheduled jobs that have not run for a long time is a
  change of its own, not part of the move.
- The PHP-FPM pool is sized from the profile's `memory_limit` (half of RAM for workers at that limit),
  not from an assumed 60 MB per worker, so a busy pool can no longer use more memory than the server
  has. A 4 GB server gets 15 workers instead of 38.
- New servers get a 2 GB swap file below 8 GB of RAM (was 2 GB), so a memory spike slows the server
  down instead of the kernel killing MariaDB.
- A migration's new server is scanned in its profile's app folder (for example `/var/www/sekela`)
  instead of a folder named after the server, which does not exist there.
- After a plan was regenerated or edited, the stage ticks at the top of a migration kept showing
  stages that had only run on the older plan version. They now start again from Plan.
- Reading a file from a server no longer buffers it all in memory when the receiver is slow, and a read
  cut short by a dropped connection now fails instead of looking complete.
- Installing PHP now points the `php` command (and `phar`, `phpize`, `php-config`) at the profile's
  branch and blocks other PHP branches in apt. Before, unattended upgrades from the PHP repository
  could pull in its newest branch through an unversioned `php-*` package, and that branch took over
  `/usr/bin/php` (seen on a new server that moved from 8.3 to 8.6 overnight). Servers set up earlier
  get this when PHP is installed again.

### Added
- The Railway project is described in `.railway/railway.ts` (Railway infrastructure as code), which
  replaces `railway.toml`; Railway stops reading `railway.toml` on 2026-12-01.
- Tulia can be deployed to Railway: `railway.toml` builds `deploy/Dockerfile`, and the README lists
  the volume and variables to set. The image no longer declares `VOLUME` or uses BuildKit cache
  mounts, which Railway's builder does not accept. When the container is started as root (Railway
  with `RAILWAY_RUN_UID=0`), it hands `/data` to the `tulia` user and drops root before starting.
- Go-live checks the new server before the static IP moves: the old server's row counts are recorded
  after the final backup (`CHECK_ROW_COUNTS`), the restored database must have the same tables and the
  same number of rows in each, and a health check (services, artisan, database, HTTPS) runs once the
  new server is out of maintenance. If either fails, go-live stops with the IP still on the old server.
- Approvals opened from a migration link back to it, and once nothing is left to approve for that
  migration a "Continue migration" button takes you back. Approving or rejecting shows an
  "Open migration" link.
- Run pages link back to their migration (or server), and a finished migration run offers
  "Continue migration" and "All migrations"; a run waiting on an approval links to it. The new
  migration wizard links back to Migrations from every step.
- A profile can name a deploy branch (`ci.branch`): the deploy pipeline pull requests target it, the
  pipeline files are read from it, and test deploys run from it. Because GitHub only starts a workflow
  on demand from the default branch, the test deploy workflow also runs on pushes to that branch, and
  Tulia follows the run a push starts when the on-demand start is refused.
- "Create the new server" adds the new instance's address to Allowed servers (audited as
  `workspace.allowlist_added`), so the following steps can reach it.

### Changed
- Renamed the product from Keelson to Tulia (packages, CLI, `TULIA_*` settings, paths and markers).
- The AI advisor uses OpenRouter, so any model it offers can be chosen: `OPENROUTER_API_KEY`,
  `TULIA_AI_MODEL` for the default, and a per-workspace model in Settings
  ([ADR 0014](docs/decisions/0014-openrouter-advisor.md)).
- "Fleet" is now "Servers" in the navigation and at `/servers`; old `/fleet` links redirect.
- Plainer wording across the app and docs (internal names, API routes and stored data unchanged):
  Go live (was cutover), Old server / New server (source / target), Set up new server (Prepare target),
  Test deploys (rehearsals), Scan (discovery), Setup issues / Setup checks (drift), Issues (findings,
  now at `/issues`; `/findings` redirects), Reversible / Replaces data (additive / destructive),
  Plan approval (plan-wide approval), Readiness checklist (pre-flight), Finish migration (sign off),
  Pause / Resume deploys (freeze / unfreeze), Deploy script updates (kit), Confirm server identity
  (pin host key), Allowed servers (remote host allowlist).

### Fixed
- "Create the new server" no longer fails with "Lightsail did not report a host key": it waits up to
  10 minutes for Lightsail to report the key once the instance has booted.
- Package installs on a new instance wait for first-boot setup (cloud-init) and for Ubuntu's automatic
  updates to release the dpkg lock instead of failing, say so in the step log, and retry downloads.
- "Move the static IP" finds the static IP by its address when the profile's name does not match the
  one in Lightsail, and says what to do if the address is not a Lightsail static IP.
- "Install TLS" finds the site in `conf.d/` as well as `sites-available/`, so go-live no longer stops
  with "No Nginx site for … in /etc/nginx/sites-available" on the Lightsail Nginx blueprint.
- "Write the Nginx site" works on Nginx builds that load only `conf.d/` (the Lightsail Nginx blueprint,
  nginx.org packages): the site goes where `nginx.conf` looks, and a packaged `conf.d/default.conf` is
  set aside. Failed file writes in operation scripts now stop the step instead of being ignored.
- The health check no longer stops silently after "www-data is in exactly one group": it reads the
  storage directory permission without `artisan tinker` (which fails as the web user). Any operation
  script that stops on an unexpected failure now names the command in the step log.
- The deploy pipeline's OPCache hook reloads the PHP-FPM matching the deploy's PHP (`php8.3` →
  `php8.3-fpm`) instead of the first one it finds, and says why when the reload is refused. "Install
  PHP" stops and disables other PHP-FPM versions (the Lightsail Nginx blueprint runs its own 8.2).
- Go-live no longer requires Slack or email: "The team is notified" stays on the readiness checklist
  as an optional item.
- Step logs no longer hide results named `passed`, `passes` or `passing` as if they were passwords.
- The "Move CI to PHP" pull request updates every workflow in `.github/workflows` (PR builds and
  extra production workflows were left on the old PHP and failed), and warns about any it cannot.
- A regenerated plan is no longer marked replaced the moment it is created, which made "Request
  approvals" fail with "This plan version was replaced".
- The stage card says why it cannot start and offers "Request approvals" or "Review the approval".
- "Cancel run" is shown as a red button.
- GitHub and AWS errors say what the service refused and which token permission is missing, instead of
  "Something went wrong on the Tulia server". The GitHub token instructions now include
  Workflows (read and write), which the deploy pull request needs.
- The staging profile uses the Lightsail-packaged Nginx blueprint (`nginx_ls_1_0`; the Bitnami one can no
  longer be launched) on the 512 MB `nano_3_0` bundle.
- The web build no longer fails on a fresh checkout (missing `public/` folder).
- Generated SSH deploy keys are always valid (the underlying generator produced an unparseable key
  about 4 times in 1,000).

## [1.0.0] - 2026-11-12

First release: everything needed to move the Sekela backend from Bitnami to clean Nginx + PHP-FPM servers
on Lightsail, with rehearsals and a rehearsed rollback.

### Added

- **Install and operations.** One Docker image (API, worker and web behind a supervisor) next to Postgres;
  `docker compose up -d` and a one-time setup link. A first-run wizard with optional two-factor
  authentication. `tulia` command line: `init`, `migrate`, `doctor`, `create-admin`, `setup-link`,
  `seed-demo`, `profile-import`. A demo workspace with a simulated fleet.
- **Security.** Server-side sessions with CSRF protection and rate-limited login; roles (owner, admin,
  operator, approver, auditor); secrets, SSH keys and credentials encrypted with an instance master key
  (envelope encryption); an append-only audit log exportable as CSV.
- **Fleet.** Servers from Lightsail or by address, with the SSH host key confirmed and pinned before first
  contact; bulk discovery; status and PHP policy badges.
- **Discovery and findings.** Read-only discovery of OS, PHP, Nginx, database, release layout, scheduler,
  deploy pipeline and security settings, with secrets redacted. Drift rules and the PHP security policy
  (patch floors, end-of-life branches, daily fleet check) as data in `policies/`. Findings with evidence,
  severity filters, a fleet-wide Findings page and CSV export.
- **Operations engine.** A catalog of typed operations with fixed, hashed scripts; runs with live
  streaming (SSE), retries, cancellation and resumable transfers; remote access only with
  `TULIA_ALLOW_REMOTE=1` and an allowlisted host.
- **Plans and approvals.** Plans generated from discovery, a target profile and the kit, with a reason for
  each step and for the target PHP version. Approval tiers (plan-wide for additive steps, individual for
  destructive steps, one each for cutover and rollback) with the server name typed, four-eyes, expiry and
  invalidation when the plan changes; plan diffs between versions.
- **Prepare target and restore.** Provisioning from profiles (base system, PHP from `ppa:ondrej/php` above
  the floor, MariaDB with a least-privilege user, deploy user, sudo allowlist, Nginx site, disabled
  scheduler, log rotation); verified backups streamed between servers without a copy on the worker;
  database, release, `.env` and permission restore with a health check.
- **Pipeline kit and rehearsals.** The `laravel-release` kit for the app repository (patch download or a
  pull request opened with the repository name typed); CI pointed at the target; rehearsal deploys checked
  afterwards. Cutover unlocks after two rehearsals pass on the current plan version.
- **Cutover and rollback.** Pre-flight checklist; maintenance mode, final backup and file sync, certificate
  transfer and certbot issuance, scheduler switch that never runs on both servers, static IP move and CI
  switch; a Roll back button until sign-off that reports writes made on the new server; post-cutover
  monitoring checks and the owner's sign-off.
- **Overview and notifications.** A dashboard of servers, findings, PHP compliance, approvals, active
  migrations and recent runs, each linking to a filtered list; a notifications bell; Slack and email
  notifications for approvals, failed runs, rehearsals and cutover events.
- **Optional modules.** strongSwan IPsec tunnels driven by the profile's `tunnels` list; an AI advisor that
  explains findings from redacted input, off unless the instance and the workspace enable it.
- **Documentation.** README with an install guide, operator runbooks in `docs/runbooks/`, and decision
  records in `docs/decisions/`.

### Known limitations

- Server profiles are created and versioned with `tulia profile-import` or the API; there is no profile
  editor in the UI.
- The final normal CI deploy after cutover is an operator check, not an automated step.
- Real-infrastructure gates (GATE 2, 5, 7 and 8 in `PROGRESS.md`) are for the operator to run.
