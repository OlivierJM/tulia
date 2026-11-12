# 0010 `http2 on;` on older Nginx

- Status: accepted · 2026-11-12

## Context
The site template in Part G.3 uses `http2 on;`, which Nginx supports from 1.25.1. Ubuntu 24.04 ships
Nginx 1.24 and `ppa:ondrej/nginx` offers nothing newer for noble; the Lightsail Nginx blueprint's
version is an open item (H.1, GATE 5).

## Decision
The template stays exactly as specified. WRITE_NGINX_SITE checks the installed Nginx version and,
below 1.25.1, removes `http2 on;` and adds `http2` to the two `listen 443 ssl` lines — the equivalent
older syntax — before `nginx -t`. The run log says when this happens.

## Consequences
The same template works on the Lightsail blueprint and on Ubuntu's packaged Nginx. If GATE 5 shows the
blueprint ships Nginx ≥ 1.25.1, nothing changes.
