# PROVISION_BASE: updates, base packages, firewall, SSH hardening, timezone, swap and blueprint cleanup.
# Args: $1 timezone, $2 swap if RAM below (MB), $3 SSH port.
tz="$1"; swap_below="$2"; ssh_port="$3"
[[ "$tz" =~ ^[A-Za-z_]+(/[A-Za-z_+-]+)*$ ]] || fail "Invalid time zone $tz"
[[ "$ssh_port" =~ ^[0-9]+$ ]] || fail "Invalid SSH port"
apt_ready
apt-get -y -q -o Dpkg::Options::=--force-confold upgrade
apt_install acl unattended-upgrades fail2ban ufw certbot curl rsync cron logrotate ssl-cert ca-certificates software-properties-common
change "Installed base packages and updates"

# Firewall: SSH, HTTP and HTTPS only.
ufw --force reset >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
for p in "$ssh_port" 80 443; do ufw allow "$p/tcp" >/dev/null; done
if ufw --force enable >/dev/null 2>&1; then change "Firewall on: only $ssh_port, 80 and 443 are open"; else echo "::warning:: ufw could not be enabled here (no kernel support); rules are configured."; fi

# SSH: keys only, no root login.
install -d /etc/ssh/sshd_config.d
cat <<CONF | install_file /etc/ssh/sshd_config.d/50-keelson.conf 0644 root:root && change "SSH: password and root login disabled" || true
# Managed by Keelson.
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
CONF
sshd -t || fail "The SSH configuration did not validate; nothing was reloaded."
svc reload ssh 2>/dev/null || svc reload sshd 2>/dev/null || true

# Time zone.
if [[ "$(cat /etc/timezone 2>/dev/null)" != "$tz" ]]; then
    ln -sf "/usr/share/zoneinfo/$tz" /etc/localtime && echo "$tz" > /etc/timezone && change "Time zone set to $tz"
fi

# Swap when RAM is small (not possible inside containers).
ram_mb=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
if [[ "$ram_mb" -lt "$swap_below" ]] && ! swapon --show | grep -q /swapfile; then
    if in_container; then echo "Swap skipped: running in a container."; else
        fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
        grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
        change "Added 2 GB swap (RAM is ${ram_mb} MB)"
    fi
fi

# Remove blueprint extras the profile does not ask for.
if dpkg -l phpmyadmin >/dev/null 2>&1; then apt-get -y -q purge phpmyadmin && change "Removed phpMyAdmin"; fi
for d in /var/www/html/phpmyadmin /usr/share/phpmyadmin; do [[ -e "$d" ]] && rm -rf "$d" && change "Removed $d"; done
if [[ -f /home/ubuntu/application_credentials ]]; then chmod 600 /home/ubuntu/application_credentials; fi

# Unattended security upgrades, including the PHP PPA once it is added.
cat <<CONF | install_file /etc/apt/apt.conf.d/20auto-upgrades 0644 root:root || true
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
svc enable fail2ban >/dev/null 2>&1 || true
svc start fail2ban >/dev/null 2>&1 || echo "::warning:: fail2ban did not start here (expected in containers)."
result ufw "$(ufw status | head -n1)"
result ram_mb "$ram_mb"
