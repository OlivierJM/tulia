# Reports size and SHA-256 of a file (used by resumable transfers). Args: $1 path, $2 "sha" to hash.
f="$1"
if [[ -f "$f" ]]; then
    result exists 1
    result bytes "$(stat -c %s "$f")"
    if [[ "${2:-}" == sha ]]; then result sha256 "$(sha256sum "$f" | cut -d' ' -f1)"; fi
else
    result exists 0
    result bytes 0
fi
