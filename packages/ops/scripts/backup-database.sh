# BACKUP_DATABASE: consistent dump of one database (Part E.5). Reads only.
# Args: $1 database, $2 .env path (for credentials), $3 output directory, $4 "check-space" to refuse
# unless the dump and the scratch restore that verifies it fit on the disk with room to spare.
# tulia:include db-lib.sh
db="$1"; env_file="$2"; out="$3"
valid_identifier "$db"
[[ "$out" == /var/backups/tulia/* ]] || fail "Backups are written under /var/backups/tulia only."
install -d -m 700 "$out"
db_connect_args "$env_file"
dump=$(dump_bin) || fail "mariadb-dump/mysqldump is not installed."
tables=$("$(mysql_bin)" "${DB_ARGS[@]}" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db'") \
    || fail "Cannot connect to the database with the .env credentials."
[[ "$tables" -gt 0 ]] || fail "Database $db has no tables (or does not exist)."
if [[ "${4:-}" == check-space ]]; then
    size=$("$(mysql_bin)" "${DB_ARGS[@]}" -N -e "SELECT COALESCE(SUM(data_length + index_length), 0) DIV 1 FROM information_schema.tables WHERE table_schema='$db'")
    datadir=$("$(mysql_bin)" "${DB_ARGS[@]}" -N -e "SELECT @@datadir")
    reserve=$((256 * 1024 * 1024))
    free_bytes() { df -PB1 "$1" | awk 'NR==2 {print $4}'; }
    for dir in "$out" "$datadir"; do
        free=$(free_bytes "$dir")
        [[ "$free" -ge $((size * 2 + reserve)) ]] \
            || fail "Not enough free disk space for $dir: $((free / 1048576)) MB free, $(((size * 2 + reserve) / 1048576)) MB needed for the dump and its restore test."
    done
fi
echo "Dumping $db ($tables tables)…"
"$dump" "${DB_ARGS[@]}" --single-transaction --quick --routines --triggers --events --hex-blob \
    --default-character-set=utf8mb4 --no-tablespaces "$db" | gzip -6 > "$out/database.sql.gz" \
    || { rm -f "$out/database.sql.gz"; fail "The dump failed; the partial file was removed."; }
gzip -t "$out/database.sql.gz"
chmod 600 "$out/database.sql.gz"
result path "$out/database.sql.gz"
result sha256 "$(sha256sum "$out/database.sql.gz" | cut -d' ' -f1)"
result bytes "$(stat -c %s "$out/database.sql.gz")"
result tables "$tables"
result database "$db"
change "Wrote $out/database.sql.gz on the old server (database only read)"
