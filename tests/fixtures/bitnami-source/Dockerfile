# Bitnami-style source server (Part G.1), for integration tests. Build context: tests/fixtures.
# Debian 12, PHP 8.1 FPM (sury) running as `daemon` behind Nginx, MariaDB with a `sekela` database
# that the app reaches as root@'%', the release layout under /opt/bitnami/nginx/html with .env and
# storage in the base directory, a scheduler cron for `bitnami`, and the drift the plan expects.
# Debian 12: packages.sury.org no longer serves PHP for Debian 11 (index lists files that 404).
FROM debian:12
ENV DEBIAN_FRONTEND=noninteractive
# Pin apt to a snapshot so the image builds the same way every time.
RUN printf '%s\n' \
      'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/20260824T000000Z bookworm main' \
      'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/20260824T000000Z bookworm-security main' \
      'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/20260824T000000Z bookworm-updates main' \
      > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y -q --no-install-recommends ca-certificates curl \
 && curl -fsSLo /usr/share/keyrings/deb.sury.org-php.gpg https://packages.sury.org/php/apt.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/deb.sury.org-php.gpg] https://packages.sury.org/php/ bookworm main" > /etc/apt/sources.list.d/php.list \
 && apt-get update \
 && apt-get install -y -q --no-install-recommends \
      openssh-server sudo acl cron rsync procps iproute2 tar gzip less openssl \
      nginx-light mariadb-server mariadb-client \
      php8.1-cli php8.1-fpm php8.1-mysql php8.1-mbstring php8.1-xml php8.1-curl php8.1-zip php8.1-gd \
      php8.1-bcmath php8.1-intl php8.1-gmp php8.1-soap php8.1-sqlite3 \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd && ssh-keygen -A \
 && sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config

# Users: bitnami (full sudo, like the Lightsail default key) in the daemon group.
RUN useradd -m -s /bin/bash -u 1000 bitnami \
 && usermod -aG daemon bitnami \
 && echo 'bitnami ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-bitnami && chmod 440 /etc/sudoers.d/90-bitnami

# Bitnami-like paths.
RUN mkdir -p /opt/bitnami/php/bin /opt/bitnami/php/var/run /opt/bitnami/nginx/sbin /opt/bitnami/nginx/conf \
      /opt/bitnami/letsencrypt/certificates /opt/bitnami/mariadb/bin /opt/bitnami/phpmyadmin \
 && ln -s /usr/bin/php8.1 /opt/bitnami/php/bin/php \
 && ln -s /usr/sbin/nginx /opt/bitnami/nginx/sbin/nginx \
 && ln -s /usr/bin/mysql /opt/bitnami/mariadb/bin/mysql \
 && printf '#!/bin/sh\necho "php-fpm already running"\n' > /opt/bitnami/ctlscript.sh && chmod 755 /opt/bitnami/ctlscript.sh \
 && echo '{"name":"nginx","version":"1.23.4","components":["nginx","php","mariadb","phpmyadmin","varnish"]}' > /opt/bitnami/.bitnami_components.json \
 && echo '<?php // phpMyAdmin placeholder' > /opt/bitnami/phpmyadmin/index.php

COPY bitnami-source/php-fpm-www.conf /etc/php/8.1/fpm/pool.d/www.conf
COPY bitnami-source/nginx.conf /etc/nginx/nginx.conf
COPY bitnami-source/setup-app.sh /usr/local/sbin/setup-app.sh
COPY bitnami-source/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY laravel-app /opt/fixture/laravel-app
COPY sekela-deployment/.github/deployment /opt/fixture/deployment
RUN chmod 755 /usr/local/sbin/setup-app.sh /usr/local/bin/entrypoint.sh && /usr/local/sbin/setup-app.sh

EXPOSE 22 80
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
