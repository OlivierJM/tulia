# Runbooks

Step-by-step procedures for operators. Each one says what to check before you start, what to do in the
Tulia UI, what to watch, and how to stop safely.

| Runbook | When |
|---|---|
| [Install, back up and upgrade Tulia](install-and-upgrade.md) | Setting up or maintaining the Tulia instance itself |
| [Register a real server](register-a-server.md) | Before Tulia touches any real server (GATE 2) |
| [Staging cutover](staging-cutover.md) | Moving Sekela staging to the new Nginx server (GATE 8) |
| [Production cutover](production-cutover.md) | The same for production, after staging has been signed off |
| [Rolling back](rollback.md) | Anything goes wrong after cutover starts and before sign-off |
