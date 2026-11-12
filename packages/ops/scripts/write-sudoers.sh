# WRITE_SUDOERS: renders the allowlist, validates with visudo -cf, installs atomically (0440).
# Args: $1 user, $2 rendered sudoers (base64).
user="$1"
[[ "$user" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || fail "Invalid user"
tmp=$(mktemp)
printf '%s' "$2" | base64 -d > "$tmp"
if grep -vE '^(#.*|)$' "$tmp" | grep -vE "^$user ALL=\(root\) NOPASSWD: /usr/bin/systemctl (reload|restart) [a-z0-9.@-]+$" | grep -q .; then
    rm -f "$tmp"; fail "The rendered sudoers contains a line outside the allowlist format."
fi
visudo -cf "$tmp" >/dev/null || { rm -f "$tmp"; fail "visudo rejected the file; nothing was installed."; }
install_file "/etc/sudoers.d/$user" 0440 root:root < "$tmp" && change "Installed /etc/sudoers.d/$user" || true
rm -f "$tmp"
visudo -c >/dev/null || fail "The sudo configuration is invalid after install."
result lines "$(grep -vcE '^(#.*|)$' "/etc/sudoers.d/$user")"
