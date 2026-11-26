# REMOVE_PHP_BRANCH: purges one PHP branch's packages (and the unversioned php-* packages that only exist
# to pull it in). Refuses while the php command uses the branch or nginx sends requests to its PHP-FPM,
# and refuses if removing it would take any non-PHP package with it.
# Args: $1 branch (8.6).
v="$1"
[[ "$v" =~ ^[5-8]\.[0-9]$ ]] || fail "Invalid PHP branch $v"
re="${v//./\\.}"
if [[ "$(readlink -f /usr/bin/php 2>/dev/null)" == "/usr/bin/php$v" ]]; then
    fail "PHP $v cannot be removed: the php command uses it. Make another branch the default first."
fi
if [[ -d /etc/nginx ]] && grep -rIlE "php$re-fpm|/etc/php/$re/" /etc/nginx 2>/dev/null | grep -q .; then
    fail "PHP $v cannot be removed: nginx sends requests to it ($(grep -rIlE "php$re-fpm|/etc/php/$re/" /etc/nginx | head -3 | tr '\n' ' ')). Point the site at another PHP-FPM first."
fi
pkgs=()
while read -r name state; do
    if [[ "$state" == installed && "$name" =~ ^php$re(-|$) ]]; then pkgs+=("$name"); fi
done < <(dpkg-query -W -f='${Package} ${db:Status-Status}\n' 2>/dev/null)
if [[ ${#pkgs[@]} -eq 0 ]]; then
    echo "No PHP $v packages are installed; nothing to remove."
    result removed ""
    exit 0
fi
apt_ready
# Look before removing: apt also removes packages that depend on these. Only PHP packages may go.
mapfile -t going < <(apt_get -s purge "${pkgs[@]}" | awk '/^Purg /{print $2}')
others=()
for p in "${going[@]}"; do
    if ! [[ "$p" =~ ^php$re(-|$) || "$p" =~ ^php-[a-z0-9]+$ ]]; then others+=("$p"); fi
done
if [[ ${#others[@]} -gt 0 ]]; then
    fail "PHP $v was not removed: it would also remove ${others[*]}. Remove or replace those first."
fi
svc stop "php$v-fpm" >/dev/null 2>&1 || true
apt_get purge -y -q "${pkgs[@]}"
change "Removed PHP $v: ${going[*]}"
result removed "${going[*]}"
