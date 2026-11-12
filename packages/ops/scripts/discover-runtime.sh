# DISCOVER_RUNTIME: PHP versions, extensions, ini values, FPM pools; Nginx (sanitized); TLS; database.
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

}

discover 2>&1 | redact
