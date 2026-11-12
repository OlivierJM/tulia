php_executable=$1

# Use 'yes' command to automatically answer 'yes' to prompts
yes | "$php_executable" artisan queue:restart

if [[ $("$php_executable" artisan list) =~ "horizon:terminate" ]]; then
  echo "Restarting Laravel Horizon."

  yes | "$php_executable" artisan horizon:terminate
fi
