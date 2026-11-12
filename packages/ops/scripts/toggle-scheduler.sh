# ENABLE_SCHEDULER / DISABLE_SCHEDULER: turns the Laravel scheduler cron entry on or off for one
# user on this server. Works with Keelson's marker and with an existing plain entry (Bitnami).
# Args: $1 user, $2 on|off.
user="$1"; want="$2"
id "$user" >/dev/null 2>&1 || fail "User $user does not exist"
tab=$(crontab -u "$user" -l 2>/dev/null || true)
if [[ "$want" == on ]]; then
    new=$(printf '%s\n' "$tab" | sed -E 's/^#KEELSON-SCHEDULER# //; s/^#KEELSON-OFF# //')
else
    new=$(printf '%s\n' "$tab" | sed -E '/schedule:run/{/^#/!s/^/#KEELSON-OFF# /}')
fi
if [[ "$new" != "$tab" ]]; then printf '%s\n' "$new" | crontab -u "$user" - && change "Scheduler $want for $user"; else echo "Scheduler already $want for $user"; fi
result active "$(crontab -u "$user" -l 2>/dev/null | grep -E 'schedule:run' | grep -vc '^#' || true)"
