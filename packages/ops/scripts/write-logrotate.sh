# WRITE_LOGROTATE: rotation for storage/logs/*.log. Args: $1 name, $2 rendered config (base64).
name="$1"
[[ "$name" =~ ^[a-z0-9-]+$ ]] || fail "Invalid name"
command -v logrotate >/dev/null || apt_install logrotate
install_b64 "/etc/logrotate.d/$name" 0644 root:root "$2" && change "Wrote /etc/logrotate.d/$name" || true
logrotate -d "/etc/logrotate.d/$name" >/dev/null 2>&1 || fail "logrotate rejected the configuration."
