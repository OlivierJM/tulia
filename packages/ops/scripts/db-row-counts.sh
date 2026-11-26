# CHECK_ROW_COUNTS: exact row count (SELECT COUNT(*)) of every table of the app database, so the
# restored database on the new server can be compared with the old one before the static IP moves.
# Counts, unlike CHECKSUM TABLE, do not depend on the MariaDB/MySQL version or row format. Read-only.
# tulia:include db-lib.sh
# Args: $1 database, $2 .env file (connection details when root has no socket access).
db="$1"; env_file="$2"
valid_identifier "$db"
db_connect_args "$env_file"
mysql=$(mysql_bin)
tables=$("$mysql" "${DB_ARGS[@]}" -N -e "SELECT table_name FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE' ORDER BY table_name")
[[ -n "$tables" ]] || fail "Database $db has no tables."
bad=$(printf '%s\n' "$tables" | grep -vE '^[A-Za-z0-9_$]{1,64}$' | head -n1 || true)
[[ -z "$bad" ]] || fail "Table name not supported by the row count: $bad"
query=$(printf '%s\n' "$tables" | sed "s/.*/SELECT '&', COUNT(*) FROM \`$db\`.\`&\`/" | sed '$!s/$/ UNION ALL/')
counts=$("$mysql" "${DB_ARGS[@]}" -N -e "$query") || fail "Could not count the rows of $db."
result tables "$(printf '%s\n' "$tables" | wc -l)"
result rows "$(printf '%s\n' "$counts" | awk -F'\t' '{s+=$2} END {print s+0}')"
result counts "$(printf '%s\n' "$counts" | base64 -w0)"
