# TRANSFER_SECRET (target side): installs the in-memory payload atomically with mode and owner.
# Args: $1 path, $2 mode (e.g. 640), $3 owner:group. The payload never touches the Keelson worker's disk.
path="$1"; mode="$2"; owner="$3"
[[ "$mode" =~ ^[0-7]{3,4}$ ]] || fail "Invalid mode $mode"
[[ "$owner" =~ ^[a-z_][a-z0-9_-]*:[a-z_][a-z0-9_-]*$ ]] || fail "Invalid owner $owner"
owner_user="${owner%%:*}"; owner_group="${owner##*:}"
id "$owner_user" >/dev/null 2>&1 || fail "User $owner_user does not exist on this server."
getent group "$owner_group" >/dev/null || fail "Group $owner_group does not exist on this server."
install -d -m 2775 "$(dirname "$path")"
umask 077
if payload | install_file "$path" "$mode" "$owner"; then
    change "Wrote $path ($mode $owner)"
else
    echo "$path already has this content"
fi
result sha256 "$(sha256sum "$path" | cut -d' ' -f1)"
