#!/bin/bash

php_executable=$1
current_release_directory_path=$2
previous_release_directory_path=$3

has_flushed_opcache=false

# Generate a random PHP file name
opcache_reset_script_file_name="$(head -c 512 /dev/urandom | tr -dc 0-9a-f | head -c 8).php"

opcache_reset_script_file_path_1="$current_release_directory_path/public/$opcache_reset_script_file_name"
opcache_reset_script_file_path_2="$previous_release_directory_path/public/$opcache_reset_script_file_name"

on_exit() {
    script_status_code=$?

    # Clean up temporary files
    [[ -f "$opcache_reset_script_file_path_1" ]] && rm "$opcache_reset_script_file_path_1"
    [[ -n "$previous_release_directory_path" && -f "$opcache_reset_script_file_path_2" ]] && rm "$opcache_reset_script_file_path_2"

    # Warn if flush failed
    if [[ "$has_flushed_opcache" == false ]]; then
        echo "::error::Failed to flush OPCache. Check your APP_URL or server configuration."
    fi

    exit "$script_status_code"
}
trap on_exit INT EXIT TERM

# Create the PHP file to reset OPCache
cat << PHP > "$opcache_reset_script_file_path_1"
<?php
echo function_exists('opcache_reset') && opcache_reset()
    ? "✅ OPCache flushed successfully.\n"
    : "::warning::OPCache is not enabled.\n";
PHP

# Copy to previous release if exists
[[ -n "$previous_release_directory_path" ]] && cp "$opcache_reset_script_file_path_1" "$opcache_reset_script_file_path_2"

# Get APP_URL from Laravel config
app_url=$(yes | "$php_executable" artisan tinker --execute "echo rtrim(config('app.url'), '/')")

echo "⏳ Pinging $app_url to flush OPCache..."
sleep 1 # wait for Nginx to recognize new release

# Try HTTP flush first
if curl "$app_url/$opcache_reset_script_file_name" --silent --show-error --fail --retry 5 --max-time 5 --retry-max-time 60; then
    has_flushed_opcache=true
else
    echo "⚠ HTTP flush failed. Using PHP CLI fallback..."
    php -r 'if(function_exists("opcache_reset")) opcache_reset(); echo "✅ OPCache reset via CLI\n";'
    has_flushed_opcache=true
fi
