# Laravel release-pipeline kit (v1)

The only changes Keelson proposes to an app repository using the "releases/N + current" deploy
(Part G.6 of the build plan). They keep working against the old server until cutover.

Change set **pipeline** (merge any time):

1. `hooks/flush-opcache.sh` reloads PHP-FPM through the sudo allowlist before the HTTP flush, and
   uses `$php_executable` for the CLI fallback.
2. `deploy.sh` copies `public/uploads` only when a previous release has it (no abort on a first
   deploy).
3. `deploy-rehearsal.yml`: `workflow_dispatch`, the same build, a deploy to the rehearsal target
   (`vars.REHEARSAL_HOST`, user `deploy`, `/var/www/<app>`, `php8.3`) and its own Slack message.
4. The deploy job gets a concurrency group, honours `vars.DEPLOY_FROZEN`, and reads host, SSH user,
   base directory and PHP binary from repository variables seeded with today's values.

Change set **php** (merge only when the target is ready): CI uses PHP 8.3 and
`config.platform.php` follows.

Keelson can open each change set as a pull request (after a confirmation) or produce a patch.
