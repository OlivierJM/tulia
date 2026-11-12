# MAINTENANCE_ON / MAINTENANCE_OFF: `artisan down` / `artisan up` on this server, run as the owner of
# the app code, and checked through Laravel's storage/framework/down marker.
# Args: $1 base directory, $2 on|off, $3 PHP executable (optional; found when empty).
base="${1%/}"; want="$2"; php="${3:-}"
[[ "$want" == on || "$want" == off ]] || fail "Say on or off."
app="$base/current"; [[ -f "$app/artisan" ]] || app="$base"
[[ -f "$app/artisan" ]] || fail "No artisan in $base/current or $base."
if [[ -z "$php" ]]; then
    for c in /opt/bitnami/php/bin/php php; do if have "$c"; then php="$c"; break; fi; done
fi
[[ -n "$php" ]] && have "$php" || fail "PHP executable ${php:-php} not found."
owner=$(stat -c %U "$app/artisan")
storage=$(readlink -f "$app/storage" 2>/dev/null || echo "$app/storage")
marker="$storage/framework/down"
if [[ "$want" == on ]]; then
    if [[ -f "$marker" ]]; then
        echo "Already in maintenance mode"
    else
        (cd "$app" && sudo -u "$owner" "$php" artisan down --retry=60) || fail "artisan down failed."
        change "Maintenance mode on for $app"
    fi
    [[ -f "$marker" ]] || fail "artisan down did not create $marker."
    result down 1
else
    if [[ -f "$marker" ]]; then
        (cd "$app" && sudo -u "$owner" "$php" artisan up) || fail "artisan up failed."
        change "Maintenance mode off for $app"
    else
        echo "Already live"
    fi
    [[ ! -f "$marker" ]] || fail "artisan up left $marker in place."
    result down 0
fi
