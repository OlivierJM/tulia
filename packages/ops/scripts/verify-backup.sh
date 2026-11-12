# VERIFY_BACKUP: checksums, archive listing and a restore test into a scratch database (Part E.5).
# Args: $1 dump path, $2 dump sha256, $3 files path, $4 files sha256, $5 expected tables, $6 .env path.
# keelson:include db-lib.sh
dump="$1"; dump_sha="$2"; files="$3"; files_sha="$4"; expected="$5"; env_file="$6"
ok=1
check() { if [[ "$2" == "$3" ]]; then echo "✓ $1"; else echo "✗ $1 (expected $2, got $3)"; ok=0; fi; }
if [[ -n "$dump" ]]; then
    check "database dump checksum" "$dump_sha" "$(sha256sum "$dump" | cut -d' ' -f1)"
    gzip -t "$dump" && echo "✓ database dump is a valid gzip" || { echo "✗ database dump is not a valid gzip"; ok=0; }
fi
if [[ -n "$files" ]]; then
    check "files archive checksum" "$files_sha" "$(sha256sum "$files" | cut -d' ' -f1)"
    if count=$(tar -tzf "$files" 2>/dev/null | grep -vc '/$'); then echo "✓ files archive lists $count files"; result files "$count"; else echo "✗ files archive cannot be listed"; ok=0; fi
fi
if [[ -n "$dump" && $ok -eq 1 ]]; then
    db_connect_args "$env_file"
    scratch="keelson_verify_$$"
    "$(mysql_bin)" "${DB_ARGS[@]}" -e "CREATE DATABASE \`$scratch\`" || fail "Cannot create a scratch database for the restore test."
    trap '"$(mysql_bin)" "${DB_ARGS[@]}" -e "DROP DATABASE IF EXISTS \`$scratch\`" >/dev/null 2>&1' EXIT
    if zcat "$dump" | "$(mysql_bin)" "${DB_ARGS[@]}" "$scratch"; then
        restored=$("$(mysql_bin)" "${DB_ARGS[@]}" -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$scratch'")
        check "restore test table count" "$expected" "$restored"
        result restoredTables "$restored"
    else
        echo "✗ restore test failed"; ok=0
    fi
fi
result verified "$ok"
[[ $ok -eq 1 ]] || fail "The backup did not verify. Nothing was restored or changed."
