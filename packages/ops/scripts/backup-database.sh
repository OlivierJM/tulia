# BACKUP_DATABASE: consistent dump of one database (Part E.5). Reads only.
# Args: $1 database, $2 .env path (for credentials), $3 output directory.
# keelson:include db-lib.sh
db="$1"; env_file="$2"; out="$3"
valid_identifier "$db"
[[ "$out" == /var/backups/keelson/* ]] || fail "Backups are written under /var/backups/keelson only."
install -d -m 700 "$out"
db_connect_args "$env_file"
dump=$(dump_bin) || fail "mariadb-dump/mysqldump is not installed."
tables=$("$(mysql_bin)" "${DB_ARGS[@]}" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db'") \
    || fail "Cannot connect to the database with the .env credentials."
[[ "$tables" -gt 0 ]] || fail "Database $db has no tables (or does not exist)."
echo "Dumping $db ($tables tables)…"
"$dump" "${DB_ARGS[@]}" --single-transaction --quick --routines --triggers --events --hex-blob \
    --default-character-set=utf8mb4 --no-tablespaces "$db" | gzip -6 > "$out/database.sql.gz"
gzip -t "$out/database.sql.gz"
chmod 600 "$out/database.sql.gz"
result path "$out/database.sql.gz"
result sha256 "$(sha256sum "$out/database.sql.gz" | cut -d' ' -f1)"
result bytes "$(stat -c %s "$out/database.sql.gz")"
result tables "$tables"
result database "$db"
change "Wrote $out/database.sql.gz on the source (database only read)"
