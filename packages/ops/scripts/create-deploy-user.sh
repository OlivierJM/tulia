# CREATE_DEPLOY_USER: the deploy user in the web group, its own authorized key, base directory 2775.
# Args: $1 user, $2 group (web group), $3 base directory, $4 authorized public key.
user="$1"; group="$2"; base="${3%/}"; key="$4"
[[ "$user" =~ ^[a-z_][a-z0-9_-]{0,31}$ && "$group" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || fail "Invalid user or group"
[[ "$key" =~ ^ssh-(ed25519|rsa)\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || fail "Invalid public key"
getent group "$group" >/dev/null || groupadd --system "$group"
if ! id "$user" >/dev/null 2>&1; then useradd --create-home --shell /bin/bash "$user" && change "Created user $user"; fi
if ! id -nG "$user" | tr ' ' '\n' | grep -qx "$group"; then usermod -aG "$group" "$user" && change "Added $user to $group"; fi
home=$(getent passwd "$user" | cut -d: -f6)
install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
printf '%s\n' "$key" | install_file "$home/.ssh/authorized_keys" 0600 "$user:$user" && change "Installed the deploy key for $user" || true
if [[ ! -d "$base" ]]; then install -d -m 2775 -o "$user" -g "$group" "$base" && change "Created $base (2775 $user:$group)"; fi
chown "$user:$group" "$base"; chmod 2775 "$base"
# Hook prerequisite (G.4): the web user must be in exactly one group.
web_groups=$(id -nG "$group" 2>/dev/null | wc -w || echo 0)
result web_user_groups "$web_groups"
result groups "$(id -nG "$user")"
