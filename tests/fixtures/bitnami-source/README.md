# Bitnami source server (test fixture)

A Debian 12 container laid out like the Sekela staging server (Part G.1 of the build plan), used by
the discovery, backup, transfer and cutover integration tests.

| Area | In the fixture | Real staging |
|---|---|---|
| OS | Debian 12 | Debian 11 Bitnami |
| PHP | 8.1.x (sury) FPM as `daemon`, socket `/opt/bitnami/php/var/run/www.sock` | 8.1.18 |
| Web | Nginx as `daemon`, `client_max_body_size 40M`, `fastcgi_read_timeout 300` | Nginx 1.23.4 (Bitnami) |
| Database | MariaDB 10.5 (Debian), `sekela`, utf8mb4_unicode_ci, app connects as `root@'%'` | MariaDB 10.11.2 |
| Layout | `/opt/bitnami/nginx/html/releases/{894,1109…1113}`, `current → 1113`, `.env` and `storage` in the base dir, owner `bitnami:daemon`, ACLs | same |
| Scheduler | `bitnami` crontab running `schedule:run` with the Bitnami PHP path | same |
| Drift | `APP_DEBUG=true`, duplicate `SESSION_*`, a `.env` value under `/opt/bitnami`, `chmod -R 777` uploads | same |
| Not migrated | `.env.save1`, the file `.env\`, `temp-folder/`, `releases/894`, `/home/bitnami/backup_script.sh`, a Supervisor program, phpMyAdmin | same |

Versions differ where Debian 12 packages differ from Bitnami's bundled builds; nothing in Tulia
depends on those patch versions.

The release content is `tests/fixtures/laravel-app` plus the real deployment scripts from
`tests/fixtures/sekela-deployment/.github/deployment`, copied **byte for byte** (a unit test checks
their SHA-256 prefixes). Secret values in `.env` are fixtures; the discovery integration test scans
every table for them.

apt sources are pinned to snapshot.debian.org so the image builds the same way every time. It moved
from Debian 11 to 12 when packages.sury.org stopped serving PHP for Debian 11 (its index lists files
that return 404).

Build context is `tests/fixtures`:

```bash
docker build -f tests/fixtures/bitnami-source/Dockerfile -t tulia-test-bitnami-source tests/fixtures
```
