# HEALTH_CHECK: services, artisan about as the web user, HTTPS through --resolve to this server, the
# database, and the deploy hook prerequisites (G.4). Read-only.
# Scope: full (after restore), monitor (full plus log errors, disk and certificate expiry, after
# go-live), site (Nginx, PHP-FPM and the site answering; used on the old server after a rollback).
# Args: $1 domain, $2 php executable, $3 base dir, $4 web user, $5 deploy user, $6 scope.
domain="$1"; php="$2"; base="${3%/}"; web="$4"; deployer="$5"; scope="${6:-full}"
failed=0
ok() { printf '✓ %s\n' "$1"; result "check_$2" 1; }
bad() { printf '✗ %s\n' "$1"; result "check_$2" 0; failed=1; }
if [[ "$scope" == site ]]; then
    pgrep -x nginx >/dev/null && ok "Nginx is running" nginx || bad "Nginx is not running" nginx
    pgrep -f "php-fpm: master" >/dev/null && ok "PHP-FPM is running" fpm || bad "PHP-FPM is not running" fpm
    code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$domain:443:127.0.0.1" "https://$domain/" || true)
    [[ "$code" =~ ^[1-5][0-9][0-9]$ ]] || code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$domain:80:127.0.0.1" "http://$domain/" || echo 000)
    [[ "$code" =~ ^(200|301|302)$ ]] && ok "The site answers $code for $domain" https || bad "The site answered $code for $domain" https
    result healthy "$((1 - failed))"
    [[ $failed -eq 0 ]] || fail "Some checks failed. Nothing was changed."
    exit 0
fi
pgrep -x nginx >/dev/null && ok "Nginx is running" nginx || bad "Nginx is not running" nginx
pgrep -f "php-fpm: master" >/dev/null && ok "PHP-FPM is running" fpm || bad "PHP-FPM is not running" fpm
fpm_user=$(ps -eo user,cmd | awk '/php-fpm: pool/ && $1!="root"{print $1; exit}')
[[ "$fpm_user" == "$web" ]] && ok "PHP-FPM workers run as $web" fpm_user || bad "PHP-FPM workers run as ${fpm_user:-nobody}, expected $web" fpm_user
pgrep -x mariadbd >/dev/null || pgrep -x mysqld >/dev/null && ok "MariaDB is running" db_running || bad "MariaDB is not running" db_running
if out=$(cd "$base/current" && sudo -u "$web" "$php" artisan about 2>&1); then ok "artisan about works as $web" artisan; else bad "artisan about failed as $web: $(echo "$out" | tail -n1)" artisan; fi
code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 --resolve "$domain:443:127.0.0.1" "https://$domain/" || echo 000)
[[ "$code" =~ ^(200|301|302)$ ]] && ok "HTTPS answers $code for $domain" https || bad "HTTPS answered $code for $domain" https
if (cd "$base/current" && sudo -u "$web" "$php" artisan migrate:status >/dev/null 2>&1); then ok "The app reaches its database" db_app; else bad "The app cannot reach its database" db_app; fi
command -v setfacl >/dev/null && ok "acl is installed" acl || bad "acl is not installed" acl
id -nG "$deployer" | tr ' ' '\n' | grep -qx "$(id -gn "$web")" && ok "$deployer is in $web's group" deploy_group || bad "$deployer is not in $web's group" deploy_group
[[ "$(id -G "$web" | wc -w)" -eq 1 ]] && ok "$web is in exactly one group" web_groups || bad "$web is in more than one group" web_groups
# Boots the app directly: tinker is a dev dependency and is missing after composer install --no-dev.
read_perm='require "vendor/autoload.php"; $app = require "bootstrap/app.php"; $app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap(); echo decoct((int) config("filesystems.disks.local.permissions.dir.public"));'
perm=$(cd "$base/current" && sudo -u "$web" "$php" -r "$read_perm" 2>/dev/null | tail -n1) || perm=""
if [[ "$perm" == 775 ]]; then ok "filesystems.php sets 0775 directories" fs_perms
elif [[ -z "$perm" ]]; then bad "Could not read the directory permission from config/filesystems.php" fs_perms
else bad "filesystems.php directory permission is $perm, expected 775" fs_perms; fi
[[ ! -e "$base/deployment-currently-running" ]] && ok "No deploy lock" no_lock || bad "A deploy lock exists" no_lock
touch_test() { sudo -u "$1" bash -c "touch '$base/storage/logs/.tulia-$1' && rm -f '$base/storage/logs/.tulia-$1'"; }
touch_test "$web" && touch_test "$deployer" && ok "storage is writable by $web and $deployer" storage_writable || bad "storage is not writable by both $web and $deployer" storage_writable
if [[ "$scope" == monitor ]]; then
    log=$(ls -t "$base"/storage/logs/laravel*.log 2>/dev/null | head -n1 || true)
    errors=0
    [[ -n "$log" ]] && errors=$(tail -n 2000 "$log" | grep -c '\.\(ERROR\|CRITICAL\|ALERT\|EMERGENCY\):' || true)
    result error_lines "$errors"
    [[ "$errors" -lt 20 ]] && ok "$errors error lines in the latest log" log_errors || bad "$errors error lines in the latest log" log_errors
    disk=$(df --output=pcent "$base" | tail -n1 | tr -dc '0-9')
    result disk_pct "$disk"
    [[ "$disk" -lt 90 ]] && ok "Disk is $disk% full" disk || bad "Disk is $disk% full" disk
    end=$(echo | openssl s_client -connect 127.0.0.1:443 -servername "$domain" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2 || true)
    if [[ -n "$end" ]]; then
        days=$(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 ))
        result cert_days "$days"
        [[ "$days" -ge 14 ]] && ok "The certificate is valid for $days more days" cert || bad "The certificate expires in $days days" cert
    else
        bad "Could not read the certificate served for $domain" cert
    fi
fi
result healthy "$((1 - failed))"
[[ $failed -eq 0 ]] || fail "Some health checks failed. Nothing was changed."
