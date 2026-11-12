<?php
return [
    'default' => env('FILESYSTEM_DISK', 'local'),
    'disks' => [
        'local' => ['driver' => 'local', 'root' => storage_path('app'), 'permissions' => ['dir' => ['public' => 0775]]],
        'public' => ['driver' => 'local', 'root' => storage_path('app/public'), 'permissions' => ['dir' => ['public' => 0775]]],
    ],
];
