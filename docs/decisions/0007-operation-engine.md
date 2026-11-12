# 0007 Operation engine: scripts on stdin, positional args, approvals at step start

- Status: accepted · 2026-11-12

## Context
B.3 forbids arbitrary command execution and string interpolation; E.5 and E.7 ask for typed,
audited operations and a persisted, resumable state machine.

## Decision
- Each operation is a module with Zod input/output, tier, timeout, privilege and a script in
  `packages/ops/scripts/` (with `lib.sh` prepended). The script travels on stdin to
  `[sudo -n] bash -s -- 'arg1' 'arg2'`; every argument is POSIX single-quoted. A payload (rendered
  template, secret moved in memory) is prepended as a base64 variable, never as a file on disk.
- The SHA-256 of the exact script text and of the canonical input are stored on each run step and in
  the `operation.executed` audit event. Inputs themselves are not audited.
- SSH connections verify the pinned `SHA256:` fingerprint in `hostVerifier`; unpinned servers are
  refused. Scanning is a separate read operation and never pins on its own; a changed key raises a
  blocking finding.
- Real servers need `KEELSON_ALLOW_REMOTE=1` **and** the host on the workspace allowlist; real AWS or
  GitHub calls need `KEELSON_ALLOW_REMOTE=1`. Fakes are always allowed.
- Approvals are checked when a step starts: read none; additive a plan-version approval;
  destructive/cutover an individual approval which is consumed on use. Runs without a plan can only
  contain read steps. A destructive step interrupted by a restart waits for a fresh approval.
- Output is redacted line by line before it is stored, streamed (run_events) or logged; private key
  blocks are suppressed across chunks; secret values read during a run are redacted exactly.
- `WorkflowRunner` abstracts execution: pg-boss in the worker, an inline runner in tests.

## Consequences
Operations are reviewable artefacts (catalog page shows script and hash). Anything that cannot be
expressed as a catalog operation cannot be done by Keelson, by design.
