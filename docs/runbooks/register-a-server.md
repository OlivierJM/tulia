# Register a real server (GATE 2)

Until this runbook is done Tulia only touches simulated servers. A scan is read-only, so this is the
safe first contact with a real server.

## Before you start

- The Lightsail default SSH key (or another key that can `sudo -n`) for the server.
- An AWS connection (Settings → Connections) if the server is a Lightsail instance, so Tulia can read its
  host key from the Lightsail API instead of trusting the network.

## Steps

1. **Allow remote operations on the instance.** Set `TULIA_ALLOW_REMOTE=1` in `deploy/.env` and run
   `docker compose -f deploy/docker-compose.yml up -d`.
2. **Allowlist the host.** Settings → Workspace → Remote host allowlist: add the server's IP or name, one
   per line. Tulia refuses every other host even with remote operations allowed.
3. **Add the server.** Servers → Add server: choose the instance, then compare the host key fingerprint with
   the one Lightsail (or the server's console, `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`) shows.
   Confirm only if they match; Tulia then refuses to connect if the server's identity changes.
4. **Add the SSH key and scan.** Paste the private key (stored encrypted, never shown again). The scan
   starts and its run streams on screen.

## Check

- The server page shows the OS, PHP version, Nginx, database, release layout and scheduler.
- Issues list setup issues and PHP policy problems with evidence; no secret values appear anywhere (passwords
  show as `[redacted]`).
- Audit log: `server.created`, `server.host_key_pinned`, and `operation.executed` for each scan step.

## If something is wrong

- *Host key mismatch*: stop. Do not confirm the new key until you know why it changed.
- *Permission denied*: the key or user is wrong; nothing was changed on the server.
- To stop all remote access at once, set `TULIA_ALLOW_REMOTE=0` and restart.
