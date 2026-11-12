# CHECK_NEW_WRITES: a fingerprint of every table (CHECKSUM TABLE) to tell whether the app wrote to the
# database since a point in time. Read-only.
# keelson:include db-lib.sh
# Args: $1 database, $2 .env file (connection details when root has no socket access).
db="$1"; env_file="$2"
valid_identifier "$db"
db_connect_args "$env_file"
mysql=$(mysql_bin)
tables=$("$mysql" "${DB_ARGS[@]}" -N -e "SELECT table_name FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE' ORDER BY table_name")
[[ -n "$tables" ]] || fail "Database $db has no tables."
list=$(printf '%s\n' "$tables" | sed "s/.*/\`$db\`.\`&\`/" | paste -sd, -)
sums=$("$mysql" "${DB_ARGS[@]}" -N -e "CHECKSUM TABLE $list EXTENDED" | sed "s/^$db\.//")
result tables "$(printf '%s\n' "$tables" | wc -l)"
result fingerprint "$(printf '%s\n' "$sums" | sha256sum | cut -d' ' -f1)"
result sums "$(printf '%s\n' "$sums" | base64 -w0)"
