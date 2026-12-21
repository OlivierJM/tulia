# INSTALL_PHP: PHP-FPM and CLI from ppa:ondrej/php (Ubuntu) or packages.sury.org (Debian), the
# profile's extensions, ini and pool templates; validated with php-fpm -t, then FPM restarted.
# Args: $1 version (8.3), $2 extensions (space separated), $3 pool (base64), $4 ini (base64), $5 web user,
#       $6 memory per FPM worker in MB (the profile's memory_limit; default 128).
v="$1"; exts="$2"; pool_b64="$3"; ini_b64="$4"; web_user="$5"; child_mb="${6:-128}"
[[ "$child_mb" =~ ^[0-9]+$ && "$child_mb" -ge 32 ]] || fail "Invalid memory per FPM worker: $child_mb"
[[ "$v" =~ ^8\.[0-9]$ ]] || fail "Invalid PHP version $v"
[[ "$exts" =~ ^[a-z0-9_\ ]+$ ]] || fail "Invalid extension list"
apt_ready
. /etc/os-release
if [[ "$ID" == "ubuntu" ]]; then
    # ppa:ondrej/php as a deb822 source pinned to the PPA's signing key (no Launchpad API call).
    if [[ ! -f /etc/apt/sources.list.d/tulia-ondrej-php.sources ]]; then
        apt_install curl gpg ca-certificates
        key_fpr=14AA40EC0831756756D7F66C4F4EA0AAE5267A6C
        for attempt in 1 2 3; do
            curl -fsS --max-time 60 "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x$key_fpr" | gpg --dearmor > /usr/share/keyrings/tulia-ondrej-php.gpg && break
            echo "Fetching the PPA key failed (attempt $attempt); retrying…"; sleep $((attempt * 5))
        done
        gpg --show-keys --with-colons /usr/share/keyrings/tulia-ondrej-php.gpg | grep -q "$key_fpr" || fail "Could not fetch the ppa:ondrej/php signing key."
        printf 'Types: deb\nURIs: https://ppa.launchpadcontent.net/ondrej/php/ubuntu\nSuites: %s\nComponents: main\nSigned-By: /usr/share/keyrings/tulia-ondrej-php.gpg\n' "$VERSION_CODENAME" \
            > /etc/apt/sources.list.d/tulia-ondrej-php.sources
        change "Added ppa:ondrej/php"
    fi
    apt_get update -q
    origin="LP-PPA-ondrej-php"
else
    if [[ ! -f /etc/apt/sources.list.d/php.list ]]; then
        curl -fsSLo /usr/share/keyrings/deb.sury.org-php.gpg https://packages.sury.org/php/apt.gpg
        echo "deb [signed-by=/usr/share/keyrings/deb.sury.org-php.gpg] https://packages.sury.org/php/ $VERSION_CODENAME main" > /etc/apt/sources.list.d/php.list
        apt_get update -q && change "Added packages.sury.org/php"
    fi
    origin="deb.sury.org"
fi
# Distro builds backport fixes under old version strings, so only the PPA build is acceptable (E.6).
candidate=$(apt-cache policy "php$v-fpm" | awk '/Candidate:/{print $2}')
if [[ "$candidate" != *sury* ]]; then
    fail "php$v-fpm would come from the distribution ($candidate), not from $origin. Check that the server can reach the PHP repository; nothing was installed."
fi
echo "php$v-fpm candidate: $candidate"
pkgs=()
for e in $exts; do
    case "$e" in fpm|cli|mysql|mbstring|xml|curl|gd|zip|bcmath|intl|gmp|soap|sqlite3|redis|imagick|opcache) pkgs+=("php$v-$e");; *) fail "Extension $e is not on the allowed list";; esac
done
apt_install "${pkgs[@]}"
change "Installed php$v with: $exts"

# Only this branch may be installed from now on, and the php command points at it (see lib.sh).
php_lock_branch "$v"

# Unattended upgrades must include the PHP repository (security fixes arrive there).
cat <<CONF | install_file /etc/apt/apt.conf.d/52tulia-php 0644 root:root && change "Unattended upgrades include $origin" || true
Unattended-Upgrade::Origins-Pattern { "origin=$origin"; };
CONF

# Pool sized from RAM: 50 % for FPM workers at their memory_limit each, the rest kept for MariaDB,
# cron jobs (artisan) and the OS, so a busy pool cannot use more memory than the server has.
ram_mb=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
max=$(( ram_mb * 50 / 100 / child_mb )); [[ $max -lt 2 ]] && max=2; [[ $max -gt 50 ]] && max=50
start=$(( max / 4 )); [[ $start -lt 1 ]] && start=1
minspare=$start; maxspare=$(( max / 2 )); [[ $maxspare -lt $minspare ]] && maxspare=$minspare
pool=$(printf '%s' "$pool_b64" | base64 -d | sed "s/__MAX_CHILDREN__/$max/; s/__START_SERVERS__/$start/; s/__MIN_SPARE__/$minspare/; s/__MAX_SPARE__/$maxspare/")
id "$web_user" >/dev/null 2>&1 || fail "Web user $web_user does not exist"
printf '%s\n' "$pool" | install_file "/etc/php/$v/fpm/pool.d/www.conf" 0644 root:root && change "Wrote the FPM pool (max_children $max for ${ram_mb} MB RAM, ${child_mb} MB per worker)" || true
for sapi in fpm cli; do
    install_b64 "/etc/php/$v/$sapi/conf.d/99-tulia.ini" 0644 root:root "$ini_b64" && change "Wrote php.ini settings for $sapi" || true
done
"php-fpm$v" -t 2>&1 || fail "php-fpm -t failed; FPM was not restarted."
svc enable "php$v-fpm" >/dev/null 2>&1 || true
svc restart "php$v-fpm"
# Only this branch serves the app. Other FPMs (a blueprint's bundled PHP) waste memory, may be out of
# support, and confuse deploy hooks that pick "the" PHP-FPM service.
if [[ -d /run/systemd/system ]]; then
    for unit in $(systemctl list-unit-files --type=service --no-legend 'php*-fpm.service' 2>/dev/null | awk '{print $1}'); do
        [[ "$unit" == "php$v-fpm.service" ]] && continue
        if systemctl is-enabled --quiet "$unit" 2>/dev/null || systemctl is-active --quiet "$unit" 2>/dev/null; then
            systemctl disable --now "$unit" >/dev/null 2>&1 && change "Stopped and disabled $unit; only php$v-fpm serves the app"
        fi
    done
fi
result version "$("php$v" -r 'echo PHP_VERSION;')"
result fpm_running "$(pgrep -fc "php-fpm: master process" || true)"
