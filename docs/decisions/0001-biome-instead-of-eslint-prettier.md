# 0001 Use Biome instead of ESLint + Prettier

- Status: accepted · 2026-11-12

## Context
The plan (E.1) asks for Biome for lint and format plus `tsc --noEmit`. One tool keeps CI fast and
configuration small.

## Decision
Biome 2 lints and formats TypeScript, JavaScript, JSON and CSS. Markdown and the byte-for-byte
fixtures in `tests/fixtures/sekela-deployment/` are excluded so the formatter never rewrites them.
Type checking is done by `tsc --noEmit`.

## Consequences
No ESLint plugins (e.g. react-hooks exhaustive deps); Biome's `useExhaustiveDependencies` covers the
most important case.
