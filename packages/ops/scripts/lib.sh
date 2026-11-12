#!/usr/bin/env bash
# Keelson operation library. Prepended to every operation script before it is sent.
# Conventions:
#   - Inputs arrive as positional arguments ($1, $2, ...); never eval them.
#   - `payload` prints the optional base64 payload (templates, secrets moved in memory).
#   - `change "text"` reports a change by name; `result key value` reports structured output.
#   - Exit non-zero on failure with a plain-English message on stderr.
set -euo pipefail
export LC_ALL=C
umask 022

payload() { printf '%s' "${KEELSON_PAYLOAD_B64:-}" | base64 -d; }
change() { printf '::change:: %s\n' "$*"; }
result() { printf '::result:: %s=%s\n' "$1" "${2:-}"; }
fail() { printf '%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
section() { printf '\n\n==================== %s ====================\n' "$1"; }
run() { printf '\n$ %s\n' "$1"; timeout 120 bash -c "$1" 2>&1 || printf '(exit %s)\n' "$?"; }

# Writes stdin to a file atomically with mode and owner; keeps a .keelson-bak copy of the previous file.
install_file() {   # path mode owner:group
    local path=$1 mode=$2 owner=$3 tmp
    tmp=$(mktemp "${path}.keelson-XXXXXX")
    cat > "$tmp"
    chmod "$mode" "$tmp"
    chown "$owner" "$tmp"
    if [[ -f "$path" ]] && cmp -s "$tmp" "$path"; then rm -f "$tmp"; return 1; fi
    [[ -f "$path" ]] && cp -p "$path" "${path}.keelson-bak"
    mv -f "$tmp" "$path"
}

apt_install() {
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "$@"
}
