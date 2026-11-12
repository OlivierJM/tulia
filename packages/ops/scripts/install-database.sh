# INSTALL_DATABASE: MariaDB at the profile version, the app database (utf8mb4_unicode_ci) and a
# least-privilege app user. Args: $1 database, $2 app user. Payload: the app user's password.
db="$1"; user="$2"
[[ "$db" =~ ^[A-Za-z0-9_]{1,64}$ && "$user" =~ ^[A-Za-z0-9_]{1,32}$ ]] || fail "Invalid database or user name"
[[ "$user" != root ]] || fail "The app must not use root."
apt_ready
apt_install mariadb-server mariadb-client
svc enable mariadb >/dev/null 2>&1 || true
svc start mariadb >/dev/null 2>&1 || true
for _ in $(seq 1 30); do mariadb -uroot -e 'SELECT 1' >/dev/null 2>&1 && break; sleep 1; done
pw=$(payload)
[[ ${#pw} -ge 24 ]] || fail "The app password is too short."
esc=${pw//\\/\\\\}; esc=${esc//\'/\\\'}
mariadb -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`$db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$user'@'localhost' IDENTIFIED BY '$esc';
CREATE USER IF NOT EXISTS '$user'@'127.0.0.1' IDENTIFIED BY '$esc';
ALTER USER '$user'@'localhost' IDENTIFIED BY '$esc';
ALTER USER '$user'@'127.0.0.1' IDENTIFIED BY '$esc';
GRANT ALL PRIVILEGES ON \`$db\`.* TO '$user'@'localhost';
GRANT ALL PRIVILEGES ON \`$db\`.* TO '$user'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL
change "Database $db and user $user (privileges on $db only)"
result version "$(mariadb -uroot -N -e 'SELECT VERSION()')"
