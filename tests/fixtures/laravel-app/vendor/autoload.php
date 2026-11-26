<?php
// Fake Composer autoloader for Tulia tests (see README.md). The health check boots the app with
// `php -r` to read config('filesystems.disks.local.permissions.dir.public'); this answers it with the
// same values the fake artisan reports.

if (!function_exists('config')) {
    function config($key = null)
    {
        $values = [
            'filesystems.disks.local.permissions.dir.public' => 0775,
            'filesystems.disks.public.permissions.dir.public' => 0775,
        ];
        return $values[$key] ?? null;
    }
}
