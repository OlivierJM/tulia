#!/usr/bin/env bash
# Starts MariaDB (first boot: creates the sekela database), PHP-FPM, Nginx and cron, then sshd.
set -euo pipefail
user="${KEELSON_LOGIN_USER:-bitnami}"
home=$(getent passwd "$user" | cut -d: -f6)
if [[ -f /keelson/authorized_keys ]]; then
    install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
    install -m 600 -o "$user" -g "$user" /keelson/authorized_keys "$home/.ssh/authorized_keys"
fi

mkdir -p /run/mysqld && chown mysql:mysql /run/mysqld
mysqld_safe --bind-address=127.0.0.1 >/var/log/mysqld.out 2>&1 &
for _ in $(seq 1 60); do mysqladmin ping --silent 2>/dev/null && break; sleep 0.5; done
if [[ ! -f /var/lib/mysql/.keelson-seeded ]]; then
    mysql <<'SQL'
CREATE DATABASE IF NOT EXISTS sekela CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'root'@'%' IDENTIFIED BY 'fixture-db-password-9f8e7d';
GRANT ALL PRIVILEGES ON *.* TO 'root'@'%' WITH GRANT OPTION;
ALTER USER 'root'@'localhost' IDENTIFIED VIA unix_socket OR mysql_native_password USING PASSWORD('fixture-db-password-9f8e7d');
FLUSH PRIVILEGES;
USE sekela;
CREATE TABLE users (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255), email VARCHAR(255) UNIQUE, created_at TIMESTAMP NULL) ENGINE=InnoDB;
CREATE TABLE sessions (id VARCHAR(255) PRIMARY KEY, user_id BIGINT UNSIGNED NULL, payload LONGTEXT, last_activity INT) ENGINE=InnoDB;
CREATE TABLE jobs (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, queue VARCHAR(255), payload LONGTEXT) ENGINE=InnoDB;
CREATE TABLE failed_jobs (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, uuid VARCHAR(255), payload LONGTEXT) ENGINE=InnoDB;
CREATE TABLE migrations (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, migration VARCHAR(255), batch INT) ENGINE=InnoDB;
INSERT INTO users (name, email, created_at) VALUES ('Abebe', 'abebe@example.test', NOW()), ('Sara', 'sara@example.test', NOW());
INSERT INTO migrations (migration, batch) VALUES ('2014_10_12_000000_create_users_table', 1);
SQL
    touch /var/lib/mysql/.keelson-seeded
fi

php-fpm8.1 --daemonize
nginx
cron
[[ -x /keelson/on-start.sh ]] && /keelson/on-start.sh
exec /usr/sbin/sshd -D -e
