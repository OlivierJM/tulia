# 0003 Toolchain versions and source-first workspace packages

- Status: accepted · 2026-11-12

## Context
E.1 asks for the latest stable versions at build time. On 12 Nov 2026 that is TypeScript 7, Vitest 5,
Vite 8 and Biome 2.6. The machine running the build has pnpm 10.12.4 and Node 24.

## Decision
- Pin `packageManager` to the installed pnpm 10.12.4; the lockfile pins every dependency.
- Workspace packages (`packages/*`) export their TypeScript source directly (`exports: ./src/index.ts`).
  There is no per-package build step: Vite bundles the web app, esbuild bundles `api`, `worker` and
  `cli` into `dist/` for the Docker image, and Vitest runs the source.
- If a newest major turns out to be incompatible with another tool, pin the previous major and record it
  here.

## Consequences
Fast type checks (one `tsc` run over the whole repo), no stale `dist/` folders inside packages, and the
Docker image contains only bundled JavaScript plus native modules.
