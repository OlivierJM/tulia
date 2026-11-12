#!/usr/bin/env bash
# Test stand-in for systemctl in a container without systemd: lists PHP-FPM services and maps
# reload/restart/start/stop/status to their SysV scripts, so the kit's flush-opcache.sh behaves as on
# a real server. Not used by Keelson's own scripts (they detect systemd).
case "${1:-}" in
    list-units)
        for f in /etc/init.d/php*-fpm; do
            [[ -x "$f" ]] && echo "$(basename "$f").service loaded active running PHP FastCGI Process Manager"
        done
        ;;
    reload)
        unit="${2%.service}"
        # systemd reloads PHP-FPM with ExecReload=kill -USR2 $MAINPID; the SysV script does not.
        if [[ "$unit" =~ ^php([0-9.]+)-fpm$ ]]; then
            master=$(pgrep -o -f "php-fpm: master process \(/etc/php/${BASH_REMATCH[1]}/fpm/" || true)
            [[ -n "$master" ]] && exec kill -USR2 "$master"
        fi
        exec service "$unit" reload
        ;;
    restart|start|stop|status)
        exec service "${2%.service}" "$1"
        ;;
    *)
        exit 0
        ;;
esac
