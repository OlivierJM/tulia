<?php
// Fake front controller: proves Nginx → PHP-FPM → current release works.
$base = dirname(__DIR__);
header('Content-Type: text/plain');
echo "sekela ok\n";
echo 'release=' . basename(realpath($base)) . "\n";
echo 'php=' . PHP_VERSION . "\n";
echo 'user=' . (function_exists('posix_getpwuid') ? posix_getpwuid(posix_geteuid())['name'] : get_current_user()) . "\n";
