# DISCOVER_APP: release layout, Laravel and Composer facts, .env key names and allowlisted values, sizes.
# Read-only. Prints keelson-discover sections; secrets are redacted on the server before output.
# keelson:include discover-common.sh

discover() {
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

}

discover 2>&1 | redact
