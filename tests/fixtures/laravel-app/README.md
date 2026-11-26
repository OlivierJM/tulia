# Fake Laravel release (test fixture)

A tiny stand-in for the Sekela Laravel 10 application, used by integration tests and the Bitnami source
container. It is **not** Laravel: `artisan` is a single PHP script that answers the commands Tulia's
discovery and the app's real deployment hooks call (`--version`, `about`, `tinker --execute`,
`migrate --force`, `db:seed --force`, `storage:link`, `config:cache`, `down`, `up`,
`schedule:list`, `schedule:run`, `queue:restart`, `list`). `vendor/autoload.php` and `bootstrap/app.php` are
stubs too: just enough for the health check, which boots the app with `php -r` to read the storage
directory permission. It reads `.env` (first value wins, as in
phpdotenv) and really connects to the database for `migrate`, so rehearsals prove the `.env` points at
the right database.

`composer.json` and `composer.lock` carry the real constraints that matter for the PHP decision
(Laravel 10.50.4, `lcobucci/jwt` 5.3.0 capped at PHP 8.3, `config.platform.php` 8.1.0).
