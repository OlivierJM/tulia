# COMPARE_SERVERS: facts about one server that Tulia compares with the other server. Read-only:
# GET requests to this server's own site, file counts and sizes, and the names (never the values)
# of the .env keys.
# Modes:
#   sample <max>                  paths of successful GET requests from the Nginx access logs
#   http <domain> <delay> <path>… status, size, content type and redirect of each path, requested
#                                 from this server itself through --resolve (no cookies, no tokens)
#   files <base dir>              file count and bytes of public/uploads and storage/app (no backups)
#   envkeys <env file>            the key names of the .env
mode="$1"; shift
case "$mode" in
sample)
    max="$1"
    [[ "$max" =~ ^[0-9]{1,4}$ ]] || fail "Invalid sample size: $max"
    logs=()
    for f in /opt/bitnami/nginx/logs/access.log /var/log/nginx/access.log \
        /opt/bitnami/nginx/logs/access.log.1 /var/log/nginx/access.log.1; do
        [[ -r "$f" ]] && logs+=("$f")
    done
    if [[ ${#logs[@]} -eq 0 ]]; then
        result paths ""
        exit 0
    fi
    # Combined log format: "GET /path?query HTTP/1.1" status. Query strings are dropped: they can
    # carry tokens. The most requested paths come first.
    paths=$(cat "${logs[@]}" 2>/dev/null \
        | awk '$6 == "\"GET" && $9 ~ /^(200|301|302)$/ {print $7}' \
        | sed 's/[?#].*//' \
        | grep -E '^/[A-Za-z0-9._~/-]{0,200}$' \
        | sort | uniq -c | sort -rn | awk '{print $2}' | head -n "$max" || true)
    result paths "$(printf '%s' "$paths" | base64 -w0)"
    ;;
http)
    domain="$1"; delay="$2"; shift 2
    [[ "$domain" =~ ^[a-z0-9.-]+$ ]] || fail "Invalid domain: $domain"
    [[ "$delay" =~ ^[0-9](\.[0-9]{1,2})?$ ]] || fail "Invalid delay: $delay"
    out=""
    for path in "$@"; do
        [[ "$path" =~ ^/[A-Za-z0-9._~/-]{0,200}$ ]] || fail "Invalid path: $path"
        line=$(curl -sk -o /dev/null --max-time 20 --max-redirs 0 \
            -w '%{http_code}\t%{size_download}\t%{content_type}\t%{redirect_url}' \
            --resolve "$domain:443:127.0.0.1" "https://$domain$path" 2>/dev/null || true)
        [[ -n "$line" ]] || line=$'000\t0\t\t'
        out+="$path"$'\t'"$line"$'\n'
        sleep "$delay"
    done
    result responses "$(printf '%s' "$out" | base64 -w0)"
    ;;
files)
    base="${1%/}"
    [[ -d "$base" ]] || fail "$base does not exist."
    count() {   # dir [exclude]
        local dir=$1
        dir=$(readlink -f "$dir" 2>/dev/null || true)
        if [[ -z "$dir" || ! -d "$dir" ]]; then printf '0\t0'; return; fi
        if [[ -n "${2:-}" ]]; then
            find "$dir" -path "$dir/$2" -prune -o -type f -printf '%s\n'
        else
            find "$dir" -type f -printf '%s\n'
        fi | awk '{n++; s+=$1} END {printf "%d\t%d", n, s}'
    }
    uploads=$'0\t0'; storage=$'0\t0'
    for d in "$base/current/public/uploads" "$base/public/uploads"; do
        if [[ -e "$d" ]]; then uploads=$(count "$d"); break; fi
    done
    for d in "$base/storage/app" "$base/current/storage/app"; do
        if [[ -e "$d" ]]; then storage=$(count "$d" backups); break; fi
    done
    result uploads "$uploads"
    result storage_app "$storage"
    ;;
envkeys)
    env_file="$1"
    [[ -f "$env_file" ]] || fail "$env_file does not exist."
    keys=$(grep -E '^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=' "$env_file" \
        | sed -E 's/^[[:space:]]*(export[[:space:]]+)?//; s/=.*//' | sort -u)
    # Keys whose value is empty, so a key present but blank on one side is reported too.
    empty=$(grep -E '^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=[[:space:]]*(""|'"''"')?[[:space:]]*$' "$env_file" \
        | sed -E 's/^[[:space:]]*(export[[:space:]]+)?//; s/=.*//' | sort -u || true)
    result keys "$(printf '%s' "$keys" | base64 -w0)"
    result empty "$(printf '%s' "$empty" | base64 -w0)"
    ;;
*) fail "Unknown mode: $mode" ;;
esac
