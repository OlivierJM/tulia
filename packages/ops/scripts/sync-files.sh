# FINAL_SYNC: copies what changed in public/uploads and storage/app (never storage/app/backups) since
# the first copy. Nothing is deleted on the new server.
# Modes:
#   manifest <base> <outdir>                        target: writes path, size and mtime of every file
#   pack <base> <outdir>                            source: payload is the manifest from the new server; archives new or changed files
#   apply <base> <archive> <sha256> <owner> <group> target: extracts the delta in place
mode="$1"; base="${2%/}"
current="$base/current"; [[ -d "$current" ]] || current="$base"
storage=$(readlink -f "$current/storage" 2>/dev/null || true)
[[ -d "$storage" ]] || storage="$base/storage"

list_files() {
    if [[ -d "$current/public/uploads" ]]; then
        (cd "$current" && find -L public/uploads -type f -printf '%p\t%s\t%T@\n')
    fi
    if [[ -d "$storage/app" ]]; then
        (cd "$storage" && find app -type f -not -path 'app/backups/*' -printf 'storage/%p\t%s\t%T@\n')
    fi
}
manifest() { list_files | awk -F'\t' '{ split($3, t, "."); print $1 "\t" $2 "\t" t[1] }' | sort; }
outdir() {
    [[ "$1" == /var/backups/tulia/?* ]] || fail "Sync files are written under /var/backups/tulia only."
    install -d -m 700 "$1"
}

case "$mode" in
manifest)
    out="${3:?}"; outdir "$out"
    manifest > "$out/target-manifest.tsv"
    chmod 600 "$out/target-manifest.tsv"
    result path "$out/target-manifest.tsv"
    result files "$(wc -l < "$out/target-manifest.tsv")"
    ;;
pack)
    out="${3:?}"; outdir "$out"
    payload > "$out/target-manifest.tsv"
    manifest > "$out/source-manifest.tsv"
    awk -F'\t' 'NR == FNR { size[$1] = $2; mtime[$1] = $3; next }
        !($1 in size) || size[$1] != $2 || $3 > mtime[$1] { print $1 }' \
        "$out/target-manifest.tsv" "$out/source-manifest.tsv" > "$out/changed.txt"
    n=$(wc -l < "$out/changed.txt")
    result files "$n"
    if [[ "$n" -eq 0 ]]; then
        rm -f "${out:?}/target-manifest.tsv" "${out:?}/source-manifest.tsv" "${out:?}/changed.txt"
        echo "Nothing changed on the old server since the first copy."
        exit 0
    fi
    grep '^public/uploads/' "$out/changed.txt" > "$out/uploads.txt" || true
    grep '^storage/' "$out/changed.txt" | sed 's#^storage/##' > "$out/storage.txt" || true
    args=()
    [[ -s "$out/uploads.txt" ]] && args+=(-C "$current" -T "$out/uploads.txt")
    [[ -s "$out/storage.txt" ]] && args+=(-C "$storage" -T "$out/storage.txt")
    tar --create --gzip --file "$out/final-sync.tar.gz" --transform 's#^app/#storage/app/#' "${args[@]}"
    chmod 600 "$out/final-sync.tar.gz"
    for f in target-manifest.tsv source-manifest.tsv changed.txt uploads.txt storage.txt; do
        rm -f "${out:?}/$f"
    done
    result path "$out/final-sync.tar.gz"
    result sha256 "$(sha256sum "$out/final-sync.tar.gz" | cut -d' ' -f1)"
    result bytes "$(stat -c %s "$out/final-sync.tar.gz")"
    change "Archived $n new or changed files on the old server (files only read)"
    ;;
apply)
    archive="$3"; sha="$4"; owner="$5"; group="$6"
    [[ "$(sha256sum "$archive" | cut -d' ' -f1)" == "$sha" ]] || fail "Checksum mismatch for $archive; nothing was copied."
    id "$owner" >/dev/null && getent group "$group" >/dev/null || fail "Owner $owner:$group does not exist."
    tmp=$(mktemp -d /tmp/tulia-sync.XXXXXX)
    tar -xzf "$archive" -C "$tmp"
    # rsync gets real paths: current is a symlink owned by the deploy user, and rsync builds with the
    # Ubuntu 3.2.8 security update refuse, as root, to follow a symlink owned by another user.
    if [[ -d "$tmp/public/uploads" ]]; then
        install -d -m 2775 -o "$owner" -g "$group" "$current/public/uploads"
        rsync -a "$tmp/public/uploads/" "$(readlink -f "$current/public/uploads")/"
    fi
    if [[ -d "$tmp/storage/app" ]]; then
        install -d "$storage/app"
        rsync -a --exclude 'backups/' "$tmp/storage/app/" "$(readlink -f "$storage/app")/"
    fi
    n=0
    while IFS= read -r -d '' f; do
        rel="${f#"$tmp"/}"
        case "$rel" in
            public/uploads/*) dest="$current/$rel" ;;
            storage/app/*) dest="$storage/${rel#storage/}" ;;
            *) continue ;;
        esac
        [[ -e "$dest" ]] || continue
        chown "$owner:$group" "$dest"
        if [[ -d "$dest" ]]; then chmod 2775 "$dest"; else chmod 664 "$dest"; n=$((n + 1)); fi
    done < <(find "$tmp" -mindepth 1 -print0)
    rm -rf "${tmp:?}"
    result files "$n"
    change "Copied $n new or changed files into uploads and storage/app"
    ;;
*) fail "Unknown mode $mode" ;;
esac
