# INSTALL_SCHEDULER: installs the Laravel scheduler cron entry for the deploy user, commented out.
# Args: $1 user, $2 rendered cron block (base64).
user="$1"
id "$user" >/dev/null 2>&1 || fail "User $user does not exist"
current=$(crontab -u "$user" -l 2>/dev/null | sed '/# keelson-scheduler/,/#KEELSON-SCHEDULER#/d' || true)
new=$(printf '%s\n%s\n' "$current" "$(printf '%s' "$2" | base64 -d)" | sed '/^$/d')
printf '%s\n' "$new" | crontab -u "$user" -
change "Installed the scheduler for $user (disabled until cutover)"
svc enable cron >/dev/null 2>&1 || true
pgrep -x cron >/dev/null || svc start cron >/dev/null 2>&1 || true
result enabled "$(crontab -u "$user" -l | grep -c '^\* \* \* \* \* .*schedule:run' || true)"
