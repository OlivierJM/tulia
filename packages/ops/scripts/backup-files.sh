# BACKUP_FILES: tar of public/uploads and storage/app without storage/app/backups (Part E.5).
# Args: $1 base directory, $2 output directory. Reads only (writes the archive).
base="${1%/}"; out="$2"
[[ "$out" == /var/backups/keelson/* ]] || fail "Backups are written under /var/backups/keelson only."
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
change "Wrote $out/files.tar.gz on the source (files only read)"
