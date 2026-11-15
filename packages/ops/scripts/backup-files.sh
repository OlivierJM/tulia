# BACKUP_FILES: tar of public/uploads and storage/app without storage/app/backups (Part E.5).
# Args: $1 base directory, $2 output directory. Reads only (writes the archive).
base="${1%/}"; out="$2"
[[ "$out" == /var/backups/tulia/* ]] || fail "Backups are written under /var/backups/tulia only."
install -d -m 700 "$out"
current="$base/current"; [[ -d "$current" ]] || current="$base"
storage=$(readlink -f "$current/storage" 2>/dev/null || true)
[[ -d "$storage" ]] || storage="$base/storage"
paths=()
[[ -d "$current/public/uploads" ]] && paths+=(-C "$current" public/uploads)
[[ -d "$storage/app" ]] && paths+=(-C "$(dirname "$storage")" "$(basename "$storage")/app")
[[ ${#paths[@]} -gt 0 ]] || fail "Neither public/uploads nor storage/app exists under $base."
tar --create --gzip --file "$out/files.tar.gz" --exclude='storage/app/backups' --exclude='*/storage/app/backups' "${paths[@]}"
chmod 600 "$out/files.tar.gz"
count=$(tar -tzf "$out/files.tar.gz" | grep -vc '/$' || true)
result path "$out/files.tar.gz"
result sha256 "$(sha256sum "$out/files.tar.gz" | cut -d' ' -f1)"
result bytes "$(stat -c %s "$out/files.tar.gz")"
result files "$count"
change "Wrote $out/files.tar.gz on the old server (files only read)"

# The code of the current release (without uploads, storage, .env and caches), so the new server's
# releases/1 is exactly the code running today.
release_dir=$(readlink -f "$base/current" 2>/dev/null || true)
if [[ -d "$release_dir" && "$release_dir" != "$base" ]]; then
    tar --create --gzip --file "$out/release.tar.gz" -C "$release_dir" \
        --exclude='./storage' --exclude='./.env' --exclude='./public/uploads' --exclude='./public/storage' \
        --exclude='./bootstrap/cache/*.php' --exclude='./node_modules' .
    chmod 600 "$out/release.tar.gz"
    result release_path "$out/release.tar.gz"
    result release_sha256 "$(sha256sum "$out/release.tar.gz" | cut -d' ' -f1)"
    result release_bytes "$(stat -c %s "$out/release.tar.gz")"
    result release_name "$(basename "$release_dir")"
    change "Wrote $out/release.tar.gz (release $(basename "$release_dir")) on the old server"
fi
