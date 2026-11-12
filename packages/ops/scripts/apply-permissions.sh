# APPLY_PERMISSIONS: owner deploy:www-data, directories 2775, files 664, default ACLs on storage and
# bootstrap/cache, .env 640. Restored storage is fixed explicitly because the deploy hook only fixes
# an empty storage directory (G.4). Args: $1 base dir, $2 owner, $3 group (web user's group).
base="${1%/}"; owner="$2"; group="$3"
[[ -d "$base" ]] || fail "$base does not exist"
command -v setfacl >/dev/null || apt_install acl
chown -R "$owner:$group" "$base"
find "$base" -type d -exec chmod 2775 {} +
find "$base" -type f ! -name .env -exec chmod 664 {} +
[[ -f "$base/.env" ]] && chmod 640 "$base/.env" && chown "$owner:$group" "$base/.env"
for d in "$base/storage" "$base"/releases/*/bootstrap/cache; do
    [[ -d "$d" ]] || continue
    setfacl -R -m "g:$group:rwX" -m "u:$owner:rwX" "$d"
    setfacl -R -d -m "g:$group:rwX" -m "u:$owner:rwX" "$d"
done
change "Owner $owner:$group, directories 2775, files 664, ACLs on storage, .env 640"
result env_mode "$(stat -c %a "$base/.env" 2>/dev/null || echo missing)"
