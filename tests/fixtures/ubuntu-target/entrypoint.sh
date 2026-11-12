#!/usr/bin/env bash
# Installs /keelson/authorized_keys for the login user, then runs sshd in the foreground.
set -euo pipefail
user="${KEELSON_LOGIN_USER:-ubuntu}"
home=$(getent passwd "$user" | cut -d: -f6)
if [[ -f /keelson/authorized_keys ]]; then
    install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
    install -m 600 -o "$user" -g "$user" /keelson/authorized_keys "$home/.ssh/authorized_keys"
fi
[[ -x /keelson/on-start.sh ]] && /keelson/on-start.sh
exec /usr/sbin/sshd -D -e
