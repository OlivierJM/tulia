# Creates a private directory for incoming artifacts. Args: $1 directory.
[[ "$1" == /var/backups/keelson/* ]] || fail "Artifacts are stored under /var/backups/keelson only."
install -d -m 700 "$1"
