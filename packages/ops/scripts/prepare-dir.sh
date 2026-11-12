# Creates a private directory for incoming artifacts. Args: $1 directory.
[[ "$1" == /var/backups/tulia/* ]] || fail "Artifacts are stored under /var/backups/tulia only."
install -d -m 700 "$1"
