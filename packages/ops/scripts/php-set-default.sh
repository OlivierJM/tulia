# SET_PHP_DEFAULT: points the php command (and phar, phpize, php-config) at an installed PHP branch and
# blocks every other branch in apt. PHP-FPM and nginx are not touched, so the site keeps its PHP.
# Args: $1 branch (8.3).
v="$1"
[[ "$v" =~ ^[5-8]\.[0-9]$ ]] || fail "Invalid PHP branch $v"
[[ -x "/usr/bin/php$v" ]] || fail "PHP $v is not installed on this server (no /usr/bin/php$v). Install it first."
before=$(readlink -f /usr/bin/php 2>/dev/null || echo none)
php_lock_branch "$v"
after=$(readlink -f /usr/bin/php)
[[ "$after" == "/usr/bin/php$v" ]] || fail "The php command still points at $after after setting it to PHP $v."
[[ "$before" == "$after" ]] || change "The php command now runs PHP $v (was $before)"
result previous "$before"
result version "$(php -r 'echo PHP_VERSION;')"
