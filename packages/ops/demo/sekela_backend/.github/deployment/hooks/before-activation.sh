php_executable=$1

yes| "$php_executable" artisan storage:link

yes| "$php_executable" artisan config:cache

yes| "$php_executable" artisan route:cache

yes| "$php_executable" artisan view:cache

"$php_executable" artisan migrate --force
yes| "$php_executable" artisan db:seed --force
