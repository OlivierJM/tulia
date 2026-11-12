# DISCOVER_SERVER: OS, resources, disk, users and groups, services, listening ports, firewall, SSH.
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

discover 2>&1 | redact
