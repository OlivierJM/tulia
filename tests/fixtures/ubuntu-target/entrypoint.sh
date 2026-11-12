#!/usr/bin/env bash
# Installs /tulia/authorized_keys for the login user, then runs sshd in the foreground.
set -euo pipefail
user="${TULIA_LOGIN_USER:-ubuntu}"
home=$(getent passwd "$user" | cut -d: -f6)
if [[ -f /tulia/authorized_keys ]]; then
    install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
    install -m 600 -o "$user" -g "$user" /tulia/authorized_keys "$home/.ssh/authorized_keys"
fi
[[ -x /tulia/on-start.sh ]] && /tulia/on-start.sh
exec /usr/sbin/sshd -D -e
