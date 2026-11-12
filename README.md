# Keelson

**Move and run your Lightsail fleet with confidence.**

Keelson is a fleet operations and migration platform for Laravel/PHP servers. It registers servers,
discovers their real state read-only, flags drift and PHP security findings, and plans, approves and runs
migrations — with rehearsals and a rehearsed rollback — through a catalog of typed, audited operations.

> Status: under construction. See [`PROGRESS.md`](PROGRESS.md).

## Quick start (production)

```bash
docker compose -f deploy/docker-compose.yml up -d
# open http://localhost:8080 and follow the first-run wizard
```

## Development

```bash
pnpm run setup   # checks tools, installs deps, git hooks, starts Postgres, migrates, seeds the demo
pnpm dev         # api + worker + web with hot reload
pnpm verify      # lint, typecheck, unit + integration tests, build
pnpm e2e         # Playwright against the demo workspace
```

## Documentation

- [Build plan](docs/BUILD_PLAN.md)
- [Decisions](docs/decisions/)
