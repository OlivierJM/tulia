# RESTORE_RELEASE (Part G.5 order): storage (with app files) → releases/1 (code + public/uploads,
# links to .env and storage) → current → releases/1. Never creates deployment-currently-running.
# Args: $1 base dir, $2 release archive, $3 release sha256, $4 files archive, $5 files sha256, $6 owner, $7 group.
base="${1%/}"; rel="$2"; rel_sha="$3"; files="$4"; files_sha="$5"; owner="$6"; group="$7"
for pair in "$rel:$rel_sha" "$files:$files_sha"; do
    f="${pair%%:*}"; s="${pair##*:}"
    [[ "$(sha256sum "$f" | cut -d' ' -f1)" == "$s" ]] || fail "Checksum mismatch for $f; nothing was restored."
done
[[ -f "$base/.env" ]] || fail "$base/.env is missing. Write the .env on the new server first (G.5 order)."
[[ -e "$base/deployment-currently-running" ]] && fail "A deploy lock exists in $base; refusing to restore."
id "$owner" >/dev/null && getent group "$group" >/dev/null || fail "Owner $owner:$group does not exist."

# Storage in the base directory, as on the old server (no shared/).
tmp=$(mktemp -d)
tar -xzf "$files" -C "$tmp"
install -d -m 2775 -o "$owner" -g "$group" "$base/storage"
if [[ -d "$tmp/storage/app" ]]; then
    rsync -a --delete --exclude 'backups/' "$tmp/storage/app/" "$base/storage/app/"
    change "Restored storage/app ($(find "$base/storage/app" -type f | wc -l) files)"
fi
mkdir -p "$base/storage/"{app/public,framework/{cache/data,sessions,testing,views},logs}

# releases/1: the old server's current code, plus its uploads.
release="$base/releases/1"
if [[ -f "$release/.tulia-restored" && "$(cat "$release/.tulia-restored")" == "$rel_sha" ]]; then
    echo "releases/1 is already restored from this archive."
else
    rm -rf "$release.tulia-new"; mkdir -p "$release.tulia-new"
    tar -xzf "$rel" -C "$release.tulia-new"
    if [[ -d "$tmp/public/uploads" ]]; then
        mkdir -p "$release.tulia-new/public"
        rsync -a "$tmp/public/uploads/" "$release.tulia-new/public/uploads/"
    fi
    rm -rf "$release.tulia-new/storage" "$release.tulia-new/.env"
    printf '%s' "$rel_sha" > "$release.tulia-new/.tulia-restored"
    install -d "$base/releases"
    rm -rf "$release"; mv "$release.tulia-new" "$release"
    change "Restored releases/1"
fi
ln -nsfr "$base/storage" "$release/storage"
ln -nsfr "$base/.env" "$release/.env"
rm -rf "$tmp"

# Activate atomically.
ln -nsfr "$release" "$base/current.tulia-new" && mv -Tf "$base/current.tulia-new" "$base/current"
change "current → releases/1"
chown -h "$owner:$group" "$base/current" "$release/storage" "$release/.env"
result current "$(readlink "$base/current")"
result uploads "$(find "$release/public/uploads" -type f 2>/dev/null | wc -l)"
