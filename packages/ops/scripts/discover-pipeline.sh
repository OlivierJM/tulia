# DISCOVER_PIPELINE: deploy hooks (content and hash), CI workflows, cron, Supervisor, sudoers, authorized keys.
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

    section "8b. CI WORKFLOWS IN THE CURRENT RELEASE"
    for f in "$current"/.github/workflows/*.yml "$current"/.github/workflows/*.yaml; do
        [[ -f "$f" ]] || continue
        echo
        echo "----- $f  sha256=$(sha256sum "$f" | cut -c1-16)"
        cat "$f"
    done
}

discover 2>&1 | redact
