# INSTALL_TLS: points the Nginx site for a domain at a certificate, checks `nginx -t` and reloads; the
# previous site file is restored if the check fails.
# Modes:
#   install <domain> <cert path> <key path>   the files were written by Tulia already
#   certbot <domain> <webroot>                issues with certbot --webroot, then switches to it
mode="$1"; domain="$2"
[[ "$domain" =~ ^[A-Za-z0-9.-]+$ ]] || fail "Invalid domain $domain"
# WRITE_NGINX_SITE puts the site in sites-available (Debian/Ubuntu packages) or conf.d (nginx.org
# packages, the Lightsail Nginx blueprint); look in both.
site=$(grep -lE "server_name[^;]*[[:space:]]$domain([[:space:];]|$)" /etc/nginx/sites-available/*.conf /etc/nginx/conf.d/*.conf 2>/dev/null | head -n1 || true)
[[ -n "$site" ]] || fail "No Nginx site for $domain in /etc/nginx/sites-available or /etc/nginx/conf.d. Run \"Write the Nginx site\" first."

switch_to() {   # cert key
    local cert="$1" key="$2" out
    [[ -s "$cert" && -s "$key" ]] || fail "The certificate or key is missing; nothing changed."
    [[ "$(openssl x509 -in "$cert" -noout -pubkey | sha256sum)" == "$(openssl pkey -in "$key" -pubout | sha256sum)" ]] \
        || fail "The certificate does not match the key; nothing changed."
    openssl x509 -in "$cert" -noout -checkend 0 >/dev/null || fail "The certificate has expired; nothing changed."
    cp -p "$site" "$site.tulia-tls-bak"
    sed -i -E "s#^([[:space:]]*ssl_certificate)[[:space:]]+[^;]+;#\1     $cert;#; s#^([[:space:]]*ssl_certificate_key)[[:space:]]+[^;]+;#\1 $key;#" "$site"
    if cmp -s "$site" "$site.tulia-tls-bak"; then
        rm -f "$site.tulia-tls-bak"
        echo "The site already uses $cert"
    elif out=$(nginx -t 2>&1); then
        svc reload nginx
        rm -f "$site.tulia-tls-bak"
        change "Nginx serves $domain with $cert"
    else
        mv -f "$site.tulia-tls-bak" "$site"
        fail "nginx -t failed with the new certificate, so the previous site was restored: $(echo "$out" | tail -n1)"
    fi
    result not_after "$(openssl x509 -in "$cert" -noout -enddate | cut -d= -f2)"
    result issuer "$(openssl x509 -in "$cert" -noout -issuer | sed 's/^issuer= *//')"
}

case "$mode" in
install) switch_to "$3" "$4" ;;
certbot)
    webroot="$3"
    have certbot || fail "certbot is not installed (PROVISION_BASE installs it)."
    install -d -m 755 "$webroot"
    certbot certonly --webroot -w "$webroot" -d "$domain" --non-interactive --agree-tos \
        --register-unsafely-without-email --keep-until-expiring
    install -d /etc/letsencrypt/renewal-hooks/deploy
    if printf '#!/bin/sh\nnginx -t && systemctl reload nginx\n' \
        | install_file /etc/letsencrypt/renewal-hooks/deploy/tulia-reload-nginx.sh 755 root:root; then
        change "Added a renewal hook that reloads Nginx"
    fi
    switch_to "/etc/letsencrypt/live/$domain/fullchain.pem" "/etc/letsencrypt/live/$domain/privkey.pem"
    if [[ -d /run/systemd/system ]]; then systemctl enable --now certbot.timer && change "Enabled certbot.timer"; fi
    ;;
*) fail "Unknown mode $mode" ;;
esac
