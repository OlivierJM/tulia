# Database helpers shared by backup, verify and restore scripts.
# Reads connection settings from a Laravel .env on the server itself, so credentials never leave it.

env_get() {   # key file → first value (phpdotenv: first wins), quotes and outer spaces stripped
    [[ -f "$2" ]] || return 0
    grep -E "^[[:space:]]*(export[[:space:]]+)?$1=" "$2" | head -n1 \
        | sed -E 's/^[^=]*=//; s/^[[:space:]]+//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/'
}

mysql_bin() { command -v mariadb || command -v mysql; }
dump_bin() { command -v mariadb-dump || command -v mysqldump; }

# Sets DB_ARGS for the mysql client: root over the unix socket when available, else the .env user.
db_connect_args() {   # env_file
    DB_ARGS=()
    if "$(mysql_bin)" -uroot -e 'SELECT 1' >/dev/null 2>&1; then
        DB_ARGS=(-uroot)
        return 0
    fi
    local host port user
    host=$(env_get DB_HOST "$1"); port=$(env_get DB_PORT "$1"); user=$(env_get DB_USERNAME "$1")
    export MYSQL_PWD
    MYSQL_PWD=$(env_get DB_PASSWORD "$1")
    DB_ARGS=(-h "${host:-127.0.0.1}" -P "${port:-3306}" -u "$user")
}

valid_identifier() { [[ "$1" =~ ^[A-Za-z0-9_]{1,64}$ ]] || fail "Invalid database name: $1"; }
