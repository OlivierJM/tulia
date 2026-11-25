<?php
// Fake application for Tulia tests (see README.md): just enough for
// `$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap()`.

return new class {
    public function make(string $abstract)
    {
        return new class {
            public function bootstrap(): void
            {
            }
        };
    }
};
