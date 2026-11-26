# WRITE_NGINX_SITE: installs the rendered site, keeps the previous file, runs nginx -t and reloads;
# reverts automatically when the check fails. Args: $1 site name, $2 rendered config (base64).
name="$1"
[[ "$name" =~ ^[a-z0-9.-]+$ ]] || fail "Invalid site name"
apt_ready
command -v nginx >/dev/null || { apt_install nginx && change "Installed Nginx"; }
install -d -m 755 /var/www/letsencrypt
# Debian/Ubuntu packages load sites-enabled/; nginx.org packages and some blueprints (the Lightsail
# Nginx blueprint) load only conf.d/. Write where nginx.conf actually looks.
main_conf=/etc/nginx/nginx.conf
includes() { grep -qE "^[[:space:]]*include[[:space:]]+(/etc/nginx/)?$1/\*" "$main_conf"; }
if includes sites-enabled; then
    install -d -m 755 /etc/nginx/sites-available /etc/nginx/sites-enabled
    avail="/etc/nginx/sites-available/$name.conf"
    enabled="/etc/nginx/sites-enabled/$name.conf"
elif includes conf.d; then
    install -d -m 755 /etc/nginx/conf.d
    avail="/etc/nginx/conf.d/$name.conf"
    enabled=""
else
    fail "$main_conf includes neither sites-enabled/* nor conf.d/*, so Tulia cannot tell where to put the site. Nothing was changed."
fi
echo "Site file: $avail"
backup=""
[[ -f "$avail" ]] && { backup="$avail.tulia-prev"; cp -p "$avail" "$backup"; }
conf=$(printf '%s' "$2" | base64 -d)
# `http2 on;` needs Nginx 1.25.1+. Older Nginx (Ubuntu 24.04 ships 1.24) gets the equivalent listen flag.
ver=$(nginx -v 2>&1 | sed -E 's|.*nginx/([0-9.]+).*|\1|')
if [[ "$(printf '%s\n1.25.1\n' "$ver" | sort -V | head -n1)" != "1.25.1" ]]; then
    conf=$(printf '%s\n' "$conf" | sed -E '/^[[:space:]]*http2 on;[[:space:]]*$/d; s/listen 443 ssl;/listen 443 ssl http2;/; s/listen \[::\]:443 ssl;/listen [::]:443 ssl http2;/')
    echo "Nginx $ver: using 'listen … ssl http2' instead of 'http2 on;'."
fi
if printf '%s\n' "$conf" | install_file "$avail" 0644 root:root; then change "Wrote $avail"; fi
[[ -z "$enabled" ]] || ln -sfn "$avail" "$enabled"
# The packaged default site answers on port 80 as default_server; take it out of the way, keeping it.
disabled=()
if [[ -e /etc/nginx/sites-enabled/default ]]; then rm -f /etc/nginx/sites-enabled/default && change "Disabled the default site"; fi
for f in /etc/nginx/conf.d/default.conf; do
    if [[ -f "$f" && "$f" != "$avail" ]]; then mv -f "$f" "$f.tulia-disabled" && disabled+=("$f") && change "Disabled $f (kept as $f.tulia-disabled)"; fi
done
if ! nginx -t 2>&1; then
    if [[ -n "$backup" ]]; then mv -f "$backup" "$avail"; else rm -f "$avail" ${enabled:+"$enabled"}; fi
    for f in "${disabled[@]}"; do mv -f "$f.tulia-disabled" "$f"; done
    fail "nginx -t failed; the previous configuration was restored and Nginx was not reloaded."
fi
svc enable nginx >/dev/null 2>&1 || true
if pgrep -x nginx >/dev/null; then svc reload nginx; else svc start nginx; fi
rm -f "$backup"
result nginx_ok 1
