# Reports the newest numeric release directory. Args: $1 base dir.
base="${1%/}"
result newest "$(ls "$base/releases" 2>/dev/null | grep -E '^[0-9]+$' | sort -n | tail -n1 || true)"
