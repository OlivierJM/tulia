# 0006 Demo mode, fake integrations and member passwords

- Status: accepted · 2026-11-12

## Context
C.2 asks for a demo workspace (from the wizard or `KEELSON_DEMO=1`) and E.9 for fake AWS, GitHub and
notifier implementations used by the demo and every E2E test.

## Decision
- `KEELSON_FAKE_INTEGRATIONS=1` gives every workspace in-memory fakes. The fake Lightsail is seeded
  with the real Sekela instances and static IPs (G.1) plus every registered server, so "pick an
  instance" and static-IP moves behave realistically. The fake GitHub has `sekela_backend` with the
  repository variables from G.6 #5 seeded to today's Bitnami values.
- The wizard's "create demo data" option seeds the demo into the new workspace.
- `KEELSON_DEMO=1` on an instance with no users creates a "Demo" workspace with owner
  `demo@keelson.local` (password from `KEELSON_DEMO_PASSWORD`, default `keelson-demo-password`).
  This is for evaluation only and is logged clearly at boot.
- `KEELSON_SETUP_TOKEN` presets the first-run token for automated installs and E2E.
- v1 has no email invitations: an admin adds a member with an initial password and shares it out of
  band. `keelson create-admin` resets an owner's password from the container.

## Consequences
Demo data is deterministic and needs no network. Fake state is in memory and resets on restart,
except what is derived from the database.
