# CONFIGURE_IPSEC / CHECK_IPSEC / DISABLE_IPSEC (Part G.8): one strongSwan IKEv2 tunnel, managed as
# marked blocks in /etc/ipsec.conf, /etc/ipsec.secrets (600) and /etc/hosts, plus one SNAT rule per
# remote host (no duplicates, persisted). The PSK arrives only in the in-memory payload.
# Modes:
#   configure <name> <conf b64> <inner ip> <remote hosts,comma> <hosts block b64> <enabled 1|0>
#   check     <name> <remote hosts,comma> <host mappings b64> <port> <enabled 1|0>
#   disable   <name>
mode="$1"; name="$2"
[[ "$name" =~ ^[a-z0-9-]+$ ]] || fail "Invalid tunnel name $name"
conn="keelson-$name"

# Replaces this tunnel's marked block in a file with stdin (an empty stdin removes it). Returns 1 if
# unchanged. Writes in place (keeps the inode): /etc/hosts is a bind mount in containers. Callers use
# it in `if`, where `set -e` does not apply, so every failure is explicit.
replace_block() {   # file mode
    local file="$1" mode="$2" tmp new
    new=$(cat)
    [[ -f "$file" ]] || install -m "$mode" /dev/null "$file" || fail "Cannot create $file"
    tmp=$(mktemp) || fail "Cannot create a temporary file"
    awk -v b="# BEGIN keelson $name" -v e="# END keelson $name" \
        '$0 == b { skip = 1; next } $0 == e { skip = 0; next } !skip' "$file" > "$tmp" || fail "Cannot read $file"
    if [[ -n "$new" ]]; then printf '%s\n%s\n%s\n' "# BEGIN keelson $name" "$new" "# END keelson $name" >> "$tmp"; fi
    if cmp -s "$tmp" "$file"; then rm -f "${tmp:?}"; return 1; fi
    chmod "$mode" "$file" || fail "Cannot set the mode of $file"
    cat "$tmp" > "$file" || fail "Cannot write $file"
    rm -f "${tmp:?}"
    return 0
}

# SNAT rules of this tunnel, one per line, in `iptables -S` form.
snat_rules() { iptables -t nat -S POSTROUTING 2>/dev/null | grep -F -- "--comment $conn" || true; }

drop_rule() {   # rule in -S form
    local parts
    read -ra parts <<< "${1/-A POSTROUTING/-D POSTROUTING}"
    iptables -t nat "${parts[@]}"
}

save_rules() { if have netfilter-persistent; then netfilter-persistent save >/dev/null 2>&1 || true; fi; }

ipsec_running() { have ipsec && ipsec status >/dev/null 2>&1; }

case "$mode" in
configure)
    conf_b64="$3"; inner="${4%/*}"; hosts_csv="$5"; hosts_b64="$6"; enabled="$7"
    [[ "$inner" =~ ^[0-9.]+$ ]] || fail "Invalid inner address $4"
    if ! have ipsec; then
        apt_ready
        apt_install strongswan strongswan-starter
        change "Installed strongswan and strongswan-starter"
    fi
    if ! have netfilter-persistent; then
        echo 'iptables-persistent iptables-persistent/autosave_v4 boolean false' | debconf-set-selections
        echo 'iptables-persistent iptables-persistent/autosave_v6 boolean false' | debconf-set-selections
        apt_ready
        apt_install iptables iptables-persistent netfilter-persistent
        change "Installed netfilter-persistent"
    fi
    if printf '%s' "$conf_b64" | base64 -d | replace_block /etc/ipsec.conf 644; then
        change "Wrote the $conn connection to /etc/ipsec.conf"
    fi
    if payload | replace_block /etc/ipsec.secrets 600; then
        change "Wrote the pre-shared key for $conn to /etc/ipsec.secrets (600; value not shown)"
    fi
    chmod 600 /etc/ipsec.secrets
    IFS=',' read -ra wanted <<< "$hosts_csv"
    # Remove rules for hosts that are no longer listed, then add the missing ones.
    while IFS= read -r rule; do
        [[ -n "$rule" ]] || continue
        dest=$(awk '{ for (i = 1; i <= NF; i++) if ($i == "-d") print $(i + 1) }' <<< "$rule")
        keep=0
        for h in "${wanted[@]}"; do [[ "$dest" == "$h/32" && "$rule" == *"--to-source $inner"* ]] && keep=1; done
        if [[ $keep -eq 0 ]]; then drop_rule "$rule"; change "Removed the SNAT rule for $dest"; fi
    done < <(snat_rules)
    for h in "${wanted[@]}"; do
        [[ "$h" =~ ^[0-9.]+$ ]] || fail "Invalid remote host $h"
        if ! iptables -t nat -C POSTROUTING -d "$h/32" -m comment --comment "$conn" -j SNAT --to-source "$inner" 2>/dev/null; then
            iptables -t nat -A POSTROUTING -d "$h/32" -m comment --comment "$conn" -j SNAT --to-source "$inner"
            change "Added SNAT to $inner for $h"
        fi
    done
    save_rules
    if printf '%s' "$hosts_b64" | base64 -d | replace_block /etc/hosts 644; then
        change "Updated the managed /etc/hosts block for $conn"
    fi
    if ipsec_running; then
        ipsec rereadsecrets >/dev/null 2>&1 || true
        ipsec reload >/dev/null 2>&1 || true
    elif [[ "$enabled" == 1 ]]; then
        svc start strongswan-starter >/dev/null 2>&1 || ipsec start >/dev/null 2>&1 || true
    fi
    if [[ "$enabled" == 1 ]]; then
        ipsec up "$conn" >/dev/null 2>&1 && change "Brought $conn up" || echo "The peer did not answer yet; strongSwan keeps trying."
    fi
    result snat_rules "$(snat_rules | grep -c . || true)"
    result configured 1
    ;;
check)
    hosts_csv="$3"; maps_b64="$4"; port="$5"; enabled="$6"
    failed=0
    ok() { printf '✓ %s\n' "$1"; result "check_$2" 1; }
    bad() { printf '✗ %s\n' "$1"; result "check_$2" 0; if [[ "$enabled" == 1 ]]; then failed=1; fi; }
    sa=$(ipsec status "$conn" 2>/dev/null || true)
    if [[ "$sa" == *ESTABLISHED* && "$sa" == *INSTALLED* ]]; then ok "$conn has an established IKE SA and installed child SAs" sa; else bad "$conn is not established" sa; fi
    n=0
    while read -r host ip; do
        [[ -n "$host" ]] || continue
        got=$(getent hosts "$host" | awk '{ print $1; exit }')
        [[ "$got" == "$ip" ]] && ok "$host resolves to $ip" "dns_$n" || bad "$host resolves to ${got:-nothing}, expected $ip" "dns_$n"
        n=$((n + 1))
    done < <(printf '%s' "$maps_b64" | base64 -d; echo)
    IFS=',' read -ra hosts <<< "$hosts_csv"
    i=0
    for h in "${hosts[@]}"; do
        if timeout 5 bash -c "</dev/tcp/$h/$port" 2>/dev/null; then ok "$h:$port is reachable" "tcp_$i"; else bad "$h:$port is not reachable" "tcp_$i"; fi
        i=$((i + 1))
    done
    result snat_rules "$(snat_rules | grep -c . || true)"
    result healthy "$((1 - failed))"
    [[ $failed -eq 0 ]] || fail "The tunnel checks failed. Nothing was changed."
    ;;
disable)
    if ipsec_running; then ipsec down "$conn" >/dev/null 2>&1 || true; fi
    replace_block /etc/ipsec.conf 644 < /dev/null && change "Removed $conn from /etc/ipsec.conf"
    replace_block /etc/ipsec.secrets 600 < /dev/null && change "Removed the pre-shared key for $conn"
    replace_block /etc/hosts 644 < /dev/null && change "Removed the managed /etc/hosts block for $conn"
    while IFS= read -r rule; do
        [[ -n "$rule" ]] || continue
        drop_rule "$rule"
        change "Removed a SNAT rule of $conn"
    done < <(snat_rules)
    save_rules
    if ipsec_running; then ipsec reload >/dev/null 2>&1 || true; fi
    result snat_rules "$(snat_rules | grep -c . || true)"
    result configured 0
    ;;
*) fail "Unknown mode $mode" ;;
esac
