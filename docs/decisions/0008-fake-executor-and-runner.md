# 0008 Fake executor in demo mode; pg-boss runner with inline runner for tests

- Status: accepted · 2026-11-12

## Context
The demo workspace and the E2E suite must work without any server (E.9), while integration tests
exercise real SSH against containers. Runs must survive restarts (E.7).

## Decision
- With `KEELSON_FAKE_INTEGRATIONS=1` every server is reached through `FakeExecutor`: host keys are
  derived from the host name, discovery scripts return the report recorded from the Bitnami fixture
  container (or a clean Ubuntu variant), and other scripts return a simulated success. Simulated
  servers need no SSH key. Production never enables this mode.
- Runs are executed by the worker from a pg-boss queue (`run.execute`, singleton per run). On boot the
  worker re-enqueues runs left `running` or `queued`. Tests use `InlineRunner`.
- Host-key scans run inside the request (read-only and quick) so the add-server flow can show the
  fingerprint immediately; everything else is enqueued.
- SSE polls `run_events` every 400 ms and honours `Last-Event-ID`; an `end` event closes the stream.

## Consequences
One code path for real and simulated runs. Polling SSE is simple and good enough for a handful of
viewers; LISTEN/NOTIFY can replace it later without API changes.
