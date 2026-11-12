# Shared discovery prelude (from tools/discover/keelson-discover.sh): helpers, path resolution and
# the redact filter. Arguments: $1 base_directory, $2 php_executable.
set +e +u +o pipefail
base_directory="${1:-/opt/bitnami/nginx/html}"
php_executable="${2:-php}"
base_directory="${base_directory%/}"


# ---------------------------------------------------------------- helpers

section() { printf '\n\n==================== %s ====================\n' "$1"; }

# Print a command, then run it with a timeout. Never pass secrets through here.
run() {
    printf '\n$ %s\n' "$1"
    timeout 120 bash -c "$1" 2>&1 || printf '(exit %s)\n' "$?"
}

have() { command -v "$1" >/dev/null 2>&1; }

# Run a command as the app owner (so artisan never creates root-owned files).
as_app() {
    if [[ $EUID -eq 0 && -n "$app_owner" && "$app_owner" != "root" ]]; then
        sudo -u "$app_owner" -H "$@"
    else
        "$@"
    fi
}

artisan() {
    printf '\n$ php artisan %s\n' "$*"
    (cd "$current" && as_app timeout 120 "$php_bin" artisan "$@" 2>&1) || printf '(exit %s)\n' "$?"
}

# Read one value from .env without printing it.
env_get() {
    [[ -f "$env_file" ]] || return 0
    grep -E "^[[:space:]]*(export[[:space:]]+)?$1=" "$env_file" | tail -n1 \
        | sed -E 's/^[^=]*=//; s/^[[:space:]]+//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/'
}

# Remove anything that looks like a secret from the final report.
redact() {
    sed -E \
        -e '/-----BEGIN [A-Z ]*PRIVATE KEY-----/,/-----END [A-Z ]*PRIVATE KEY-----/c\[REDACTED PRIVATE KEY BLOCK]' \
        -e 's/((pass(word)?|passwd|pwd|secret|token|[a-z0-9_]*key)[A-Za-z0-9_]*[[:space:]]*[=:][[:space:]]*)[^[:space:],;]+/\1[REDACTED]/Ig' \
        -e "s/(IDENTIFIED BY( PASSWORD)? )'[^']*'/\1'[REDACTED]'/Ig" \
        -e "s/(USING( PASSWORD\()? )'[^']*'/\1'[REDACTED]'/Ig" \
        -e 's/((fastcgi_param|env|set)[[:space:]]+[$A-Za-z0-9_]*(pass|secret|token|key)[A-Za-z0-9_]*[[:space:]]+)[^;]+/\1[REDACTED]/Ig' \
        -e 's#([a-z][a-z0-9+.-]*://[^:/@[:space:]]+:)[^@[:space:]]+@#\1[REDACTED]@#Ig'
}

# ---------------------------------------------------------------- resolve paths

resolve_bin() {   # name, fallback paths...
    local name=$1; shift
    if have "$name"; then command -v "$name"; return; fi
    for p in "$@"; do [[ -x "$p" ]] && { echo "$p"; return; }; done
}

php_bin=$(resolve_bin "$php_executable" /opt/bitnami/php/bin/php /usr/bin/php)
nginx_bin=$(resolve_bin nginx /opt/bitnami/nginx/sbin/nginx /usr/sbin/nginx)
mysql_bin=$(resolve_bin mysql /opt/bitnami/mysql/bin/mysql /opt/bitnami/mariadb/bin/mysql /usr/bin/mariadb)

current="$base_directory/current"
[[ -d "$current" ]] || current="$base_directory"      # non-release layout fallback

if [[ -f "$base_directory/shared/.env" ]]; then
    env_file="$base_directory/shared/.env"
elif [[ -f "$base_directory/.env" ]]; then
    env_file="$base_directory/.env"
else
    env_file="$current/.env"
fi

app_owner=$(stat -c %U "$current" 2>/dev/null)
web_user=$(ps axo comm,user | grep -E "[a]pache|[h]ttpd|[_]www|[w]ww-data|[n]ginx" | grep -v root \
    | sort | awk '{print $NF}' | uniq | head -n1)   # same detection as set-file-permissions.sh

export php_bin nginx_bin current base_directory

