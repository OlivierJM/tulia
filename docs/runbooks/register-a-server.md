# Register a real server (GATE 2)

Until this runbook is done Keelson only touches simulated servers. Discovery is read-only, so this is the
safe first contact with a real server.

## Before you start

- The Lightsail default SSH key (or another key that can `sudo -n`) for the server.
- An AWS connection (Settings → Connections) if the server is a Lightsail instance, so Keelson can read its
  host key from the Lightsail API instead of trusting the network.

## Steps

1. **Allow remote operations on the instance.** Set `KEELSON_ALLOW_REMOTE=1` in `deploy/.env` and run
   `docker compose -f deploy/docker-compose.yml up -d`.
2. **Allowlist the host.** Settings → Workspace → Remote host allowlist: add the server's IP or name, one
   per line. Keelson refuses every other host even with remote operations allowed.
3. **Add the server.** Fleet → Add server: choose the instance, then compare the host key fingerprint with
   the one Lightsail (or the server's console, `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`) shows.
   Confirm only if they match; Keelson pins it and refuses any other key later.
4. **Add the SSH key and discover.** Paste the private key (stored encrypted, never shown again). Discovery
   starts and its run streams on screen.

## Check

- The server page shows the OS, PHP version, Nginx, database, release layout and scheduler.
- Findings list drift and PHP policy issues with evidence; no secret values appear anywhere (passwords
  show as `[redacted]`).
- Audit log: `server.created`, `server.host_key_pinned`, and `operation.executed` for each discovery step.

## If something is wrong

- *Host key mismatch*: stop. Do not re-pin until you know why the key changed.
- *Permission denied*: the key or user is wrong; nothing was changed on the server.
- To stop all remote access at once, set `KEELSON_ALLOW_REMOTE=0` and restart.
