#!/usr/bin/env bash
# Tulia operation library. Prepended to every operation script before it is sent.
# Conventions:
#   - Inputs arrive as positional arguments ($1, $2, ...); never eval them.
#   - `payload` prints the optional base64 payload (templates, secrets moved in memory).
#   - `change "text"` reports a change by name; `result key value` reports structured output.
#   - Exit non-zero on failure with a plain-English message on stderr.
set -euo pipefail
export LC_ALL=C
umask 022

payload() { printf '%s' "${TULIA_PAYLOAD_B64:-}" | base64 -d; }
change() { printf '::change:: %s\n' "$*"; }
result() { printf '::result:: %s=%s\n' "$1" "${2:-}"; }
fail() { printf '%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
section() { printf '\n\n==================== %s ====================\n' "$1"; }
run() { printf '\n$ %s\n' "$1"; timeout 120 bash -c "$1" 2>&1 || printf '(exit %s)\n' "$?"; }

# Writes stdin to a file atomically with mode and owner; keeps a .tulia-bak copy of the previous file.
install_file() {   # path mode owner:group
    local path=$1 mode=$2 owner=$3 tmp
    tmp=$(mktemp "${path}.tulia-XXXXXX")
    cat > "$tmp"
    chmod "$mode" "$tmp"
    chown "$owner" "$tmp"
    if [[ -f "$path" ]] && cmp -s "$tmp" "$path"; then rm -f "$tmp"; return 1; fi
    [[ -f "$path" ]] && cp -p "$path" "${path}.tulia-bak"
    mv -f "$tmp" "$path"
}

# apt-get that waits for the dpkg lock instead of failing. A new instance runs cloud-init and
# unattended-upgrades on first boot, which hold the lock for several minutes.
apt_get() {
    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=900 -o Acquire::Retries=5 "$@"
}

apt_install() {
    apt_get install -y -q --no-install-recommends "$@"
}

# True inside a container (no systemd, no swap, no kernel tuning).
in_container() { [[ -f /.dockerenv || -f /run/.containerenv ]] || grep -qaE 'docker|containerd|kubepods' /proc/1/cgroup 2>/dev/null; }

# Service control that works with systemd and with SysV scripts (containers in tests).
svc() {   # action service
    if [[ -d /run/systemd/system ]]; then systemctl "$1" "$2"; else service "$2" "$1"; fi
}

# Writes a base64 argument to a file atomically (see install_file). Returns 1 if unchanged.
install_b64() {   # path mode owner base64
    printf '%s' "$4" | base64 -d | install_file "$1" "$2" "$3"
}

apt_ready() {
    export DEBIAN_FRONTEND=noninteractive
    # First boot: let cloud-init finish (it starts the package updates) before touching apt.
    if command -v cloud-init >/dev/null 2>&1 && ! cloud-init status 2>/dev/null | grep -qE 'status: (done|disabled|error)'; then
        printf 'Waiting for first-boot setup (cloud-init) to finish…\n'
        timeout 900 cloud-init status --wait >/dev/null 2>&1 || true
        printf 'First-boot setup finished.\n'
    fi
    if pgrep -x unattended-upgr >/dev/null 2>&1; then
        printf 'Ubuntu automatic updates are running; waiting for the package lock (up to 15 minutes)…\n'
    fi
    if [[ ! -f /var/lib/apt/periodic/tulia-updated ]] || [[ -n "$(find /var/lib/apt/periodic/tulia-updated -mmin +60 2>/dev/null)" ]]; then
        apt_get update -q
        mkdir -p /var/lib/apt/periodic && touch /var/lib/apt/periodic/tulia-updated
    fi
}
