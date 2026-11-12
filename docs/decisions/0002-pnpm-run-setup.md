# 0002 `pnpm run setup` instead of `pnpm setup`

- Status: accepted · 2026-11-12

## Context
Part C.3 lists `pnpm setup`. `setup` is a pnpm built-in command (it configures `PNPM_HOME`), and pnpm
runs built-ins before package scripts, so `pnpm setup` would never reach our script.

## Decision
The script is still called `setup` in `package.json`, and the docs say `pnpm run setup`. `dev`, `verify`
and `e2e` are not built-ins and work as written.

## Consequences
One extra word for developers. README and CI use `pnpm run setup`.
