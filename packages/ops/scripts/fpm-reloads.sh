# Counts PHP-FPM reloads recorded in its log (used before and after a test deploy). Args: $1 PHP version.
v="$1"
[[ "$v" =~ ^8\.[0-9]$ ]] || fail "Invalid PHP version"
log="/var/log/php$v-fpm.log"
result reloads "$(grep -c 'Reloading in progress' "$log" 2>/dev/null || true)"
