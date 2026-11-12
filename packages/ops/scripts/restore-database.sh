# RESTORE_DATABASE: loads a verified dump into the named database on this server (destructive).
# The current contents are dumped first so the step can be undone.
# Args: $1 dump path, $2 dump sha256, $3 database, $4 expected tables.
# keelson:include db-lib.sh
dump="$1"; sha="$2"; db="$3"; expected="$4"
valid_identifier "$db"
[[ "$(sha256sum "$dump" | cut -d' ' -f1)" == "$sha" ]] || fail "The dump's checksum does not match; nothing was restored."
gzip -t "$dump" || fail "The dump is not a valid gzip; nothing was restored."
m=$(mysql_bin)
"$m" -uroot -e 'SELECT 1' >/dev/null 2>&1 || fail "Cannot reach MariaDB as root over the local socket."
existing=$("$m" -uroot -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db'")
if [[ "$existing" -gt 0 ]]; then
    pre="/var/backups/keelson/pre-restore/$db-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
    install -d -m 700 /var/backups/keelson/pre-restore
    "$(dump_bin)" -uroot --single-transaction --routines --triggers --events "$db" | gzip > "$pre"
    chmod 600 "$pre"
    change "Saved the previous $db ($existing tables) to $pre"
    result previous "$pre"
fi
"$m" -uroot -e "DROP DATABASE IF EXISTS \`$db\`; CREATE DATABASE \`$db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
zcat "$dump" | "$m" -uroot "$db" || fail "Loading the dump failed. The previous contents are in ${pre:-(none)}."
tables=$("$m" -uroot -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db'")
[[ "$tables" == "$expected" ]] || fail "Restored $tables tables, expected $expected."
change "Restored $db ($tables tables)"
result tables "$tables"
