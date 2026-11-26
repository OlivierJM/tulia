#!/bin/sh
# Runs a command as the tulia user. The image already runs as tulia; this matters only when a
# platform starts it as root to give it a root-owned volume (Railway with RAILWAY_RUN_UID=0).
# Then /data is handed to tulia and root is dropped before the command runs.
set -e
if [ "$(id -u)" = "0" ]; then
  data="${TULIA_DATA_DIR:-/data}"
  mkdir -p "$data"
  chown -R tulia:tulia "$data"
  chmod 700 "$data"
  exec setpriv --reuid=tulia --regid=tulia --init-groups -- "$@"
fi
exec "$@"
