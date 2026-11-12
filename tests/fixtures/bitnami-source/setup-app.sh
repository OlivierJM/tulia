#!/usr/bin/env bash
# Lays out the Sekela release directory like the real staging server (Part G.1). Runs at image build.
set -euo pipefail
base=/opt/bitnami/nginx/html
mkdir -p "$base/releases"
for n in 894 1109 1110 1111 1112 1113; do
    r="$base/releases/$n"
    cp -a /opt/fixture/laravel-app "$r"
    mkdir -p "$r/.github"
    cp -a /opt/fixture/deployment "$r/.github/deployment"
    rm -rf "$r/storage"
    ln -s "$base/storage" "$r/storage"
    ln -s "$base/.env" "$r/.env"
done
ln -s "$base/releases/1113" "$base/current"

# Shared storage in the base directory (no shared/ dir), with 5 GB of backups in reality (a few KB here).
mkdir -p "$base/storage/app/public" "$base/storage/app/backups/Sekela" "$base/storage/framework/"{cache,sessions,views} "$base/storage/logs"
head -c 4096 /dev/urandom > "$base/storage/app/backups/Sekela/2026-11-12-08-00-00.zip"
echo "local.INFO: fixture log line" > "$base/storage/logs/laravel.log"
echo "exported" > "$base/storage/app/public/export.csv"

# .env in the base directory. Values are fixtures; the tests assert none of the secret ones leak.
cat > "$base/.env" <<'ENV'
APP_NAME=Sekela
APP_ENV=staging
APP_KEY=base64:Zml4dHVyZS1hcHAta2V5LXNob3VsZC1uZXZlci1sZWFrIQ==
APP_DEBUG=true
APP_URL=https://testapi.sekela.app
LOG_CHANNEL=stack
DB_CONNECTION=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_DATABASE= sekela
DB_USERNAME=root
DB_PASSWORD=fixture-db-password-9f8e7d
SESSION_DRIVER=database
SESSION_LIFETIME=120
QUEUE_CONNECTION=sync
CACHE_DRIVER=file
FILESYSTEM_DISK=local
MAIL_MAILER=smtp
MAIL_HOST=smtp.gmail.com
MAIL_PORT=587
MAIL_USERNAME=noreply@sekela.app
MAIL_PASSWORD=fixture-gmail-app-password
MAIL_ENCRYPTION=tls
BACKUP_TEMP_PATH=/opt/bitnami/nginx/html/storage/app/backup-temp
JWT_SECRET=fixture-jwt-secret-value-0123456789
SESSION_DRIVER=file
SESSION_LIFETIME=60
ENV
cp "$base/.env" "$base/.env.save1"
cp "$base/.env" "$base/.env\\"
mkdir -p "$base/temp-folder"

chown -R bitnami:daemon "$base"
find "$base" -type d -exec chmod 2775 {} +
chmod 640 "$base/.env"
setfacl -R -m g:daemon:rwX -m d:g:daemon:rwX "$base/storage" || true

# Uploads are copied into each release; deploy.sh makes them 777.
chmod -R 777 "$base/releases/1113/public/uploads"

# Scheduler and backup cron for bitnami (the Bitnami PHP path is drift).
cat > /tmp/bitnami.cron <<'CRON'
* * * * * cd /opt/bitnami/nginx/html/current && /opt/bitnami/php/bin/php artisan schedule:run >> /dev/null 2>&1
CRON
crontab -u bitnami /tmp/bitnami.cron
rm /tmp/bitnami.cron
echo '#!/bin/sh' > /home/bitnami/backup_script.sh && chmod 755 /home/bitnami/backup_script.sh
mkdir -p /etc/supervisor/conf.d && printf '[program:queue]\ncommand=/opt/bitnami/php/bin/php /opt/bitnami/nginx/html/current/artisan queue:work\nautostart=false\n' > /etc/supervisor/conf.d/sekela-queue.conf

# Lego certificate (self-signed stand-in) for INSTALL_TLS.
openssl req -x509 -newkey rsa:2048 -nodes -days 61 -subj "/CN=testapi.sekela.app" \
  -keyout /opt/bitnami/letsencrypt/certificates/testapi.sekela.app.key \
  -out /opt/bitnami/letsencrypt/certificates/testapi.sekela.app.crt 2>/dev/null
chmod 600 /opt/bitnami/letsencrypt/certificates/testapi.sekela.app.key
