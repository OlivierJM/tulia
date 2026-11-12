# 0004 One image: tini + a Node supervisor running API and worker

- Status: accepted · 2026-11-12

## Context
C.1 asks for two compose services (`keelson` and `postgres`), with API, worker and web in one image.

## Decision
- The API bundle serves the built web app with `@fastify/static` (SPA fallback for non-`/api` paths).
- `apps/api` bundles three entry points with esbuild: `main.js` (API), `worker.js` (from `apps/worker`)
  and `cli.js` (from `apps/cli`). `supervisor.js` forks API and worker, restarts a crashed child with
  exponential back-off, and forwards SIGTERM/SIGINT. `tini` is PID 1.
- `pnpm deploy --prod` with a hoisted `node_modules` provides the npm dependencies the bundles import.
- The image runs as uid 10001; `/data` (mode 700) holds keys and state.
- Health: `/healthz` (process up) is the image HEALTHCHECK; `/readyz` (database answers) is the compose
  healthcheck. Health probes are not request-logged.

## Consequences
One image to build, scan and ship. Scaling API and worker independently later means running the same
image twice with `node dist/main.js` / `node dist/worker.js` as the command.
