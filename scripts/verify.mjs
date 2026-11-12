#!/usr/bin/env node
// `pnpm verify`: exactly what CI runs. Lint, typecheck, unit tests, integration tests, build.
import { color, run, step } from './lib.mjs';

const started = Date.now();
step('Lint and format (Biome)');
run('pnpm', ['exec', 'biome', 'ci', '.']);
step('Typecheck (tsc --noEmit)');
run('pnpm', ['run', 'typecheck']);
step('Unit tests');
run('pnpm', ['exec', 'vitest', 'run', '--project', 'unit']);
if (process.env.KEELSON_SKIP_INTEGRATION === '1') {
  console.log(color.dim('  integration tests skipped (KEELSON_SKIP_INTEGRATION=1)'));
} else {
  step('Integration tests');
  run('pnpm', ['exec', 'vitest', 'run', '--project', 'integration']);
}
step('Build');
run('pnpm', ['run', 'build']);
console.log(`\n${color.green('✓ verify passed')} in ${Math.round((Date.now() - started) / 1000)}s`);
