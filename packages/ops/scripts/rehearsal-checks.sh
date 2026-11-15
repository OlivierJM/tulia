# Checks after a test deploy deploy (Part F 7.2): current → newest release, a new release was activated,
# PHP-FPM was reloaded (OPCache flushed), release count, permissions, and the .env database is this
# server's. Args: $1 base dir, $2 keep releases, $3 deploy user, $4 web user, $5 database, $6 PHP
# executable, $7 FPM reloads before the deploy, $8 newest release before the deploy.
base="${1%/}"; keep="$2"; deployer="$3"; web="$4"; db="$5"; php="$6"; reloads_before="$7"; release_before="$8"
failed=0
ok() { printf '✓ %s\n' "$1"; result "check_$2" 1; }
bad() { printf '✗ %s\n' "$1"; result "check_$2" 0; failed=1; }
newest=$(ls "$base/releases" | grep -E '^[0-9]+$' | sort -n | tail -n1)
current=$(basename "$(readlink -f "$base/current")")
[[ "$current" == "$newest" ]] && ok "current points to the newest release ($newest)" current_newest || bad "current points to $current, the newest release is $newest" current_newest
[[ "$newest" -gt "${release_before:-0}" ]] && ok "The test deploy activated a new release ($release_before → $newest)" new_release || bad "No new release was activated (still $newest)" new_release
v=$(echo "$php" | sed -E 's/^php//')
reloads_after=$(grep -c 'Reloading in progress' "/var/log/php$v-fpm.log" 2>/dev/null || true)
if [[ "${reloads_after:-0}" -gt "${reloads_before:-0}" ]]; then
    ok "PHP-FPM was reloaded (OPCache flushed)" fpm_reloaded
else
    bad "PHP-FPM was not reloaded; OPCache may serve the previous release (reloads in log: ${reloads_before:-0} → ${reloads_after:-0})" fpm_reloaded
    tail -n 5 "/var/log/php$v-fpm.log" 2>/dev/null | sed 's/^/  fpm log: /'
fi
count=$(ls "$base/releases" | grep -cE '^[0-9]+$')
[[ "$count" -le "$keep" ]] && ok "$count releases kept (limit $keep)" release_count || bad "$count releases kept, limit is $keep" release_count
grp=$(stat -c %G "$base/storage"); mode=$(stat -c %a "$base/storage")
[[ "$grp" == "$(id -gn "$web")" && "$mode" == 2775 ]] && ok "storage is 2775 with group $grp" storage_perms || bad "storage is $mode with group $grp" storage_perms
[[ "$(stat -c %a "$base/.env")" == 640 ]] && ok ".env is 640" env_mode || bad ".env is $(stat -c %a "$base/.env")" env_mode
env_db=$(grep -E '^DB_DATABASE=' "$base/.env" | head -n1 | cut -d= -f2- | tr -d ' "'"'")
env_host=$(grep -E '^DB_HOST=' "$base/.env" | head -n1 | cut -d= -f2- | tr -d ' "'"'")
if [[ "$env_db" == "$db" && "$env_host" =~ ^(127\.0\.0\.1|localhost)$ ]] && (cd "$base/current" && sudo -u "$web" "$php" artisan migrate:status >/dev/null 2>&1); then
    ok ".env uses this server's database ($db on $env_host)" env_database
else
    bad ".env database is ${env_db:-?} on ${env_host:-?}, expected $db on this server" env_database
fi
id -nG "$deployer" | tr ' ' '\n' | grep -qx "$(id -gn "$web")" && ok "$deployer deploys into $web's group" deploy_group || bad "$deployer is not in $web's group" deploy_group
result newest "$newest"
result passed "$((1 - failed))"
