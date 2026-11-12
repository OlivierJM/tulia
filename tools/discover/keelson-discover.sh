#!/usr/bin/env bash
#
# keelson-discover.sh - read-only discovery for a Laravel server (Bitnami or plain Ubuntu/Debian).
#
# What it does:  collects OS, PHP, Nginx, database, Laravel, deployment-layout, hooks, workers,
#                cron, SSL, users and security facts into ONE report file.
# What it never does: change files, restart services, run migrations, or print secrets.
#                The only file it writes is the report (mode 600).
#
# Usage:
#   sudo bash keelson-discover.sh [base_directory] [php_executable]
#   sudo bash keelson-discover.sh /opt/bitnami/nginx/html php
#
# Run with sudo so it can read Nginx, cron, sudoers and other users' crontabs.
# Artisan commands are run as the owner of the app directory (never as root), so no root-owned
# files end up in storage/.
#
# Review the report before sharing it. Secrets are redacted, but a human check is still wise.

base_directory="${1:-/opt/bitnami/nginx/html}"
php_executable="${2:-php}"
base_directory="${base_directory%/}"

umask 077
report="/tmp/keelson-discovery-$(hostname -s)-$(date +%Y%m%d-%H%M%S).txt"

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

# ---------------------------------------------------------------- main

main() {
    section "0. RUN INFO"
    echo "report:          $report"
    echo "date (local):    $(date)"
    echo "date (UTC):      $(date -u)"
    echo "run as:          $(whoami) (EUID=$EUID)"
    echo "base_directory:  $base_directory"
    echo "current:         $current -> $(readlink -f "$current" 2>/dev/null)"
    echo ".env file used:  $env_file"
    echo "app owner:       ${app_owner:-unknown}"
    echo "web user:        ${web_user:-NOT DETECTED}"
    echo "php binary:      ${php_bin:-NOT FOUND}"
    echo "nginx binary:    ${nginx_bin:-NOT FOUND}"
    echo "mysql client:    ${mysql_bin:-NOT FOUND}"
    [[ $EUID -ne 0 ]] && echo "WARNING: not running as root; some sections will be incomplete."

    # ------------------------------------------------------------------
    section "1. OS, HARDWARE, TIME"
    run "cat /etc/os-release"
    run "uname -a"
    run "nproc; free -h"
    run "df -hT -x tmpfs -x devtmpfs"
    run "timedatectl 2>/dev/null || cat /etc/timezone"
    run "uptime"

    section "1b. LIGHTSAIL / EC2 METADATA (IMDSv2)"
    if have curl; then
        tok=$(curl -s -m 2 -X PUT http://169.254.169.254/latest/api/token \
              -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' 2>/dev/null)
        if [[ -n "$tok" ]]; then
            for k in instance-id instance-type placement/availability-zone placement/region public-ipv4 local-ipv4 ipv6; do
                printf '%-28s %s\n' "$k" "$(curl -s -m 2 -H "X-aws-ec2-metadata-token: $tok" \
                    "http://169.254.169.254/latest/meta-data/$k" 2>/dev/null || echo n/a)"
            done
        else
            echo "metadata service not reachable"
        fi
    fi

    # ------------------------------------------------------------------
    section "2. BITNAMI STACK"
    if [[ -d /opt/bitnami ]]; then
        run "ls -la /opt/bitnami"
        run "cat /opt/bitnami/.bitnami_components.json 2>/dev/null || cat /opt/bitnami/properties.ini 2>/dev/null"
        [[ -f /home/bitnami/bitnami_credentials ]] && echo "note: /home/bitnami/bitnami_credentials exists (NOT read)"
        run "/opt/bitnami/ctlscript.sh status 2>/dev/null"
        run "ls -la /opt/bitnami/letsencrypt /opt/bitnami/bncert-tool* 2>/dev/null"
    else
        echo "No /opt/bitnami directory (not a Bitnami server)."
    fi

    # ------------------------------------------------------------------
    section "3. PHP"
    if [[ -n "$php_bin" ]]; then
        run "\"$php_bin\" -v"
        run "\"$php_bin\" --ini"
        run "\"$php_bin\" -m"
        run "\"$php_bin\" -r 'foreach([\"memory_limit\",\"upload_max_filesize\",\"post_max_size\",\"max_execution_time\",\"max_input_time\",\"max_input_vars\",\"date.timezone\",\"display_errors\",\"expose_php\",\"opcache.enable\",\"opcache.enable_cli\",\"opcache.validate_timestamps\",\"opcache.revalidate_freq\",\"opcache.revalidate_path\",\"opcache.memory_consumption\",\"realpath_cache_size\",\"disable_functions\"] as \$k) printf(\"%-30s %s\n\", \$k, var_export(ini_get(\$k), true));'"
        run "ls -la /usr/bin/php* /opt/bitnami/php/bin 2>/dev/null; ls /etc/php 2>/dev/null"
    fi

    section "3b. PHP-FPM"
    run "ps -eo user,group,pid,etime,cmd | grep -E '[p]hp-fpm'"
    run "for f in /opt/bitnami/php/etc/php-fpm.conf /opt/bitnami/php/etc/php-fpm.d/*.conf /etc/php/*/fpm/php-fpm.conf /etc/php/*/fpm/pool.d/*.conf; do [ -f \"\$f\" ] && { echo \"--- \$f\"; grep -vE '^[[:space:]]*(;|\$)' \"\$f\"; }; done"
    run "ls -la /opt/bitnami/php/var/run/ /run/php/ 2>/dev/null"

    # ------------------------------------------------------------------
    section "4. NGINX / APACHE"
    if [[ -n "$nginx_bin" ]]; then
        run "\"$nginx_bin\" -V"
        run "\"$nginx_bin\" -T 2>&1 | grep -vE '^[[:space:]]*#|^[[:space:]]*\$' | grep -vE '^[[:space:]]+[a-z]+/[a-z0-9.+-]+[[:space:]]+[a-z0-9 ]+;\$'"
    fi
    run "ps -eo user,cmd | grep -E '[a]pache2|[h]ttpd' | head -5"

    section "4b. SSL CERTIFICATES (public parts only)"
    if [[ -n "$nginx_bin" ]] && have openssl; then
        for crt in $("$nginx_bin" -T 2>/dev/null | awk '$1=="ssl_certificate"{gsub(";","",$2); print $2}' | sort -u); do
            echo "--- $crt -> $(readlink -f "$crt")"
            openssl x509 -in "$crt" -noout -subject -issuer -startdate -enddate 2>&1
            openssl x509 -in "$crt" -noout -text 2>/dev/null | grep -A1 'Subject Alternative Name' | tail -n1
        done
    fi
    run "ls -la /etc/letsencrypt/live 2>/dev/null; ls -la /opt/bitnami/letsencrypt/certificates 2>/dev/null"

    # ------------------------------------------------------------------
    section "5. DEPLOYMENT LAYOUT (releases / current / shared)"
    run "ls -la \"$base_directory\""
    run "ls -la \"$base_directory/releases\" 2>/dev/null"
    run "readlink \"$base_directory/current\"; readlink -f \"$base_directory/current\""
    [[ -d "$base_directory/deployment-currently-running" ]] \
        && echo "WARNING: lock directory deployment-currently-running EXISTS (stale or running deploy)" \
        || echo "lock directory: not present (good)"
    run "ls -la \"$current/\" | head -60"
    run "ls -la \"$current/storage\" \"$current/.env\" \"$current/public/storage\" 2>&1"
    run "ls -la \"$base_directory/shared\" 2>/dev/null"

    section "5b. SIZES (disk planning)"
    run "du -sh \"$base_directory\" 2>/dev/null"
    run "for r in \"$base_directory\"/releases/*/; do printf '%-50s %8s  uploads=%s\n' \"\$r\" \"\$(du -sh \"\$r\" 2>/dev/null | cut -f1)\" \"\$(du -sh \"\$r/public/uploads\" 2>/dev/null | cut -f1)\"; done"
    run "du -sh \"$current/public/uploads\" 2>/dev/null; find \"$current/public/uploads\" -type f 2>/dev/null | wc -l"
    run "du -sh \"$(readlink -f "$current/storage")\" \"$(readlink -f "$current/storage")\"/* 2>/dev/null"
    run "du -sh \"$(readlink -f "$current/storage")\"/app/* 2>/dev/null"

    section "5c. PERMISSIONS / OWNERSHIP"
    run "stat -c '%U:%G %a %n' \"$base_directory\" \"$current\" \"$(readlink -f "$current")\" \"$(readlink -f "$current/storage")\" \"$env_file\" \"$current/public/uploads\" \"$current/bootstrap/cache\" 2>&1"
    run "find \"$current/public/uploads\" ! -user \"${app_owner:-root}\" -printf '%u:%g %m %p\n' 2>/dev/null | head -20"
    run "find \"$current/public/uploads\" ! -readable 2>/dev/null | head -20"
    run "getfacl -p \"$(readlink -f "$current/storage")\" 2>/dev/null | head -20"

    # ------------------------------------------------------------------
    section "6. .ENV (names; values only for non-secret keys)"
    if [[ -f "$env_file" ]]; then
        allow='^(APP_NAME|APP_ENV|APP_DEBUG|APP_URL|APP_TIMEZONE|APP_LOCALE|LOG_CHANNEL|LOG_STACK|LOG_LEVEL|DB_CONNECTION|DB_HOST|DB_PORT|DB_DATABASE|DB_SOCKET|BROADCAST_DRIVER|BROADCAST_CONNECTION|CACHE_DRIVER|CACHE_STORE|CACHE_PREFIX|FILESYSTEM_DISK|FILESYSTEM_DRIVER|QUEUE_CONNECTION|QUEUE_DRIVER|SESSION_DRIVER|SESSION_LIFETIME|SESSION_DOMAIN|SESSION_SECURE_COOKIE|REDIS_HOST|REDIS_PORT|REDIS_CLIENT|MAIL_MAILER|MAIL_DRIVER|MAIL_HOST|MAIL_PORT|MAIL_ENCRYPTION|AWS_DEFAULT_REGION|AWS_BUCKET|AWS_URL|SCOUT_DRIVER|TELESCOPE_ENABLED|HORIZON_[A-Z_]+|[A-Z_]+_PATH|[A-Z_]+_DIR|[A-Z_]+_SOCKET)$'
        while IFS= read -r line || [[ -n "$line" ]]; do
            [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
            [[ "$line" != *=* ]] && continue
            key="${line%%=*}"; key="${key#export }"; key="${key//[[:space:]]/}"
            val="${line#*=}"
            if [[ "$key" =~ $allow && ! "$key" =~ (PASSWORD|SECRET|KEY|TOKEN) ]]; then
                echo "$key=$val"
            elif [[ -z "$val" || "$val" == '""' || "$val" == "''" ]]; then
                echo "$key=<empty>"
            else
                echo "$key=<hidden>"
            fi
            [[ "$val" == *"/opt/bitnami"* ]] && echo "   ^ DRIFT: $key references /opt/bitnami"
        done < "$env_file"
    else
        echo ".env not found"
    fi

    # ------------------------------------------------------------------
    section "7. LARAVEL / COMPOSER"
    if [[ -f "$current/artisan" && -n "$php_bin" ]]; then
        artisan --version
        artisan about
        printf '\n$ php artisan tinker (selected config values)\n'
        (cd "$current" && as_app timeout 60 "$php_bin" artisan tinker --execute '
            $c = fn($k) => config($k);
            $db = config("database.default");
            foreach ([
              "app.env","app.debug","app.url","app.timezone","database.default",
              "database.connections.$db.driver","queue.default","cache.default","session.driver",
              "filesystems.default","mail.default","logging.default","broadcasting.default",
            ] as $k) { printf("%-40s %s\n", $k, json_encode($c($k))); }
            printf("%-40s %s\n", "filesystems local dir perm", decoct((int) config("filesystems.disks.local.permissions.dir.public")));
            printf("%-40s %s\n", "filesystems public dir perm", decoct((int) config("filesystems.disks.public.permissions.dir.public")));
        ' 2>&1) || echo "(tinker failed)"
        artisan migrate:status
        artisan schedule:list
        run "ls -la \"$current/bootstrap/cache\""
    fi

    section "7b. composer.json"
    [[ -f "$current/composer.json" ]] && "$php_bin" -r '
        $c = json_decode(file_get_contents($argv[1]), true);
        foreach (["require", "require-dev"] as $s) {
            echo "[$s]\n";
            foreach (($c[$s] ?? []) as $k => $v) echo "  $k: $v\n";
        }
        echo "[config.platform] " . json_encode($c["config"]["platform"] ?? null) . "\n";
        echo "[scripts] " . implode(", ", array_keys($c["scripts"] ?? [])) . "\n";
    ' "$current/composer.json" 2>&1

    section "7c. composer.lock (installed packages and platform requirements)"
    [[ -f "$current/composer.lock" ]] && "$php_bin" -r '
        $l = json_decode(file_get_contents($argv[1]), true);
        $req = [];
        echo "[packages]\n";
        foreach (($l["packages"] ?? []) as $p) {
            echo "  {$p["name"]} {$p["version"]}\n";
            foreach (($p["require"] ?? []) as $k => $v)
                if ($k === "php" || strpos($k, "ext-") === 0) $req[$k][] = "{$p["name"]} ($v)";
        }
        echo "[packages-dev count] " . count($l["packages-dev"] ?? []) . "\n";
        echo "[platform] " . json_encode($l["platform"] ?? null) . "\n";
        echo "[platform-overrides] " . json_encode($l["platform-overrides"] ?? null) . "\n";
        echo "[php / ext requirements from installed packages]\n";
        ksort($req);
        foreach ($req as $k => $who) echo "  $k <- " . implode(", ", array_unique($who)) . "\n";
    ' "$current/composer.lock" 2>&1

    section "7d. vendor platform check"
    run "grep -oE 'PHP_VERSION_ID >= [0-9]+|extension_loaded\\(.[a-z_]+.\\)' \"$current/vendor/composer/platform_check.php\" 2>/dev/null | sort -u"

    # ------------------------------------------------------------------
    section "8. DEPLOY HOOKS SHIPPED WITH THE CURRENT RELEASE"
    for f in "$current"/.github/deployment/*.sh "$current"/.github/deployment/hooks/*.sh; do
        [[ -f "$f" ]] || continue
        echo
        echo "----- $f  sha256=$(sha256sum "$f" | cut -c1-16)"
        cat "$f"
    done
    echo
    echo "----- DRIFT SCAN (hooks, app config, cron, supervisor)"
    grep -rnE '/opt/bitnami|ctlscript|bitnami\.php-fpm|\bdaemon\b|StrictHostKeyChecking|chmod -R 777|sudo ' \
        "$current/.github/deployment" "$current/config" /etc/crontab /etc/cron.d /etc/supervisor 2>/dev/null \
        | grep -v '^Binary' | head -80

    # ------------------------------------------------------------------
    section "9. DATABASE"
    db_conn=$(env_get DB_CONNECTION)
    echo "DB_CONNECTION=$db_conn  DB_HOST=$(env_get DB_HOST)  DB_PORT=$(env_get DB_PORT)  DB_DATABASE=$(env_get DB_DATABASE)  DB_SOCKET=$(env_get DB_SOCKET)"
    run "ps -eo user,cmd | grep -E '[m]ysqld|[m]ariadbd|[p]ostgres' | head -3"
    if [[ "$db_conn" =~ ^(mysql|mariadb)$ && -n "$mysql_bin" ]]; then
        db_name=$(env_get DB_DATABASE)
        db_sock=$(env_get DB_SOCKET)
        db_args=(-u "$(env_get DB_USERNAME)" --connect-timeout=5 -t)
        if [[ -n "$db_sock" ]]; then db_args+=(--socket="$db_sock")
        else db_args+=(-h "$(env_get DB_HOST)" -P "$(env_get DB_PORT)"); fi
        export MYSQL_PWD
        MYSQL_PWD=$(env_get DB_PASSWORD)          # used in memory only, never printed
        dbq() { printf '\n-- %s\n' "$1"; timeout 120 "$mysql_bin" "${db_args[@]}" -e "$2" 2>&1; }

        dbq "server" "SELECT VERSION() version, @@version_comment comment, @@character_set_server charset, @@collation_server collation, @@sql_mode sql_mode, @@time_zone tz, @@system_time_zone sys_tz, @@log_bin log_bin, @@max_allowed_packet max_packet, @@lower_case_table_names lctn;"
        dbq "schemas and sizes (MB)" "SELECT table_schema, COUNT(*) tables, ROUND(SUM(data_length+index_length)/1024/1024,1) mb FROM information_schema.tables GROUP BY table_schema;"
        dbq "engines in $db_name" "SELECT engine, COUNT(*) n FROM information_schema.tables WHERE table_schema='$db_name' GROUP BY engine;"
        dbq "table collations in $db_name" "SELECT table_collation, COUNT(*) n FROM information_schema.tables WHERE table_schema='$db_name' GROUP BY table_collation;"
        dbq "largest tables" "SELECT table_name, table_rows, ROUND((data_length+index_length)/1024/1024,1) mb FROM information_schema.tables WHERE table_schema='$db_name' ORDER BY data_length+index_length DESC LIMIT 15;"
        dbq "routines / triggers / events / views" "SELECT (SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema='$db_name') routines, (SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema='$db_name') triggers, (SELECT COUNT(*) FROM information_schema.events WHERE event_schema='$db_name') events, (SELECT COUNT(*) FROM information_schema.views WHERE table_schema='$db_name') views;"
        dbq "definers used (must exist on target)" "SELECT DISTINCT definer FROM information_schema.routines WHERE routine_schema='$db_name' UNION SELECT DISTINCT definer FROM information_schema.triggers WHERE trigger_schema='$db_name' UNION SELECT DISTINCT definer FROM information_schema.views WHERE table_schema='$db_name';"
        dbq "app user grants" "SHOW GRANTS FOR CURRENT_USER();"
        dbq "queue backlog (if database queue)" "SELECT (SELECT COUNT(*) FROM \`$db_name\`.jobs) pending_jobs, (SELECT COUNT(*) FROM \`$db_name\`.failed_jobs) failed_jobs;"
        unset MYSQL_PWD
    else
        echo "Skipping SQL checks (connection '$db_conn' or no mysql client)."
    fi

    # ------------------------------------------------------------------
    section "10. BACKGROUND WORK: QUEUES, HORIZON, CRON, SUPERVISOR, TIMERS"
    run "ps -eo user,pid,etime,cmd | grep -E '[a]rtisan|[h]orizon|[s]upervisord'"
    for u in root bitnami daemon www-data "$app_owner"; do
        id "$u" >/dev/null 2>&1 || continue
        echo; echo "--- crontab for $u"; crontab -l -u "$u" 2>&1
    done | awk '!seen[$0]++'
    run "cat /etc/crontab; ls -la /etc/cron.d; for f in /etc/cron.d/*; do echo \"--- \$f\"; grep -vE '^[[:space:]]*(#|\$)' \"\$f\"; done"
    run "ls -la /etc/supervisor/conf.d /etc/supervisor/supervisord.conf 2>/dev/null; for f in /etc/supervisor/conf.d/*; do echo \"--- \$f\"; cat \"\$f\"; done 2>/dev/null"
    run "systemctl list-timers --all --no-pager 2>/dev/null | head -30"
    run "systemctl list-units --type=service --state=running --no-pager 2>/dev/null"

    section "10b. REDIS / MAIL / OTHER SERVICES"
    run "command -v redis-cli && redis-cli INFO server 2>&1 | grep -E 'redis_version|tcp_port' ; redis-cli PING 2>&1"
    run "command -v sendmail postfix exim4 msmtp 2>/dev/null; ls -la /usr/sbin/sendmail 2>/dev/null"
    run "ls /etc/logrotate.d 2>/dev/null"

    # ------------------------------------------------------------------
    section "11. USERS, GROUPS, SUDO"
    for u in "$app_owner" "$web_user" bitnami daemon www-data ubuntu; do
        [[ -n "$u" ]] && id "$u" 2>/dev/null
    done | sort -u
    run "getent group daemon www-data bitnami"
    run "sudo -l -U \"${app_owner:-bitnami}\" 2>&1"
    run "ls -la /etc/sudoers.d/"
    run "command -v setfacl getfacl"

    section "12. SSH AND SECURITY"
    run "sshd -T 2>/dev/null | grep -Ei '^(port|permitrootlogin|passwordauthentication|pubkeyauthentication|kbdinteractiveauthentication|allowusers|allowgroups) '"
    run "for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf \"\$f\"; done"
    run "for h in /root /home/*; do f=\"\$h/.ssh/authorized_keys\"; [ -f \"\$f\" ] && { echo \"--- \$f\"; ssh-keygen -lf \"\$f\"; }; done"
    run "ss -tlnp"
    run "ufw status verbose 2>/dev/null || echo 'ufw not installed'"
    run "systemctl is-active fail2ban 2>/dev/null; dpkg -l unattended-upgrades 2>/dev/null | tail -1"
    run "apt-get -s upgrade 2>/dev/null | grep -c '^Inst' | sed 's/^/pending package upgrades: /'"

    # ------------------------------------------------------------------
    section "13. OTHER APPS ON THIS SERVER (for fleet reuse)"
    run "find /opt/bitnami /var/www /home /srv -maxdepth 6 \\( -name artisan -o -name wp-config.php \\) -type f 2>/dev/null | grep -v '/releases/' | head -20"

    # ------------------------------------------------------------------
    section "14. QUICK SUMMARY"
    echo "OS:              $(. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME")"
    echo "CPU / RAM:       $(nproc) cores / $(free -h | awk '/Mem:/{print $2}')"
    echo "Disk free (/):   $(df -h / | awk 'NR==2{print $4" free of "$2}')"
    echo "PHP:             $("$php_bin" -r 'echo PHP_VERSION;' 2>/dev/null)"
    echo "Laravel:         $(cd "$current" 2>/dev/null && as_app "$php_bin" artisan --version 2>/dev/null)"
    echo "Nginx:           $([[ -n "$nginx_bin" ]] && "$nginx_bin" -v 2>&1 | cut -d/ -f2)"
    echo "DB connection:   $(env_get DB_CONNECTION) @ $(env_get DB_HOST)"
    echo "Queue / Session: $(env_get QUEUE_CONNECTION) / $(env_get SESSION_DRIVER)"
    echo "Base dir:        $base_directory  (current -> $(readlink "$base_directory/current" 2>/dev/null))"
    echo "Releases kept:   $(ls "$base_directory/releases" 2>/dev/null | wc -l)"
    echo "Uploads size:    $(du -sh "$current/public/uploads" 2>/dev/null | cut -f1)"
    echo "App owner / web: $app_owner / $web_user"
}

main 2>&1 | redact > "$report"
chmod 600 "$report"
echo "Done. Report written to: $report"
echo "Review it, then copy it off the server, e.g.:"
echo "  scp -P 22 <user>@<host>:$report ."
