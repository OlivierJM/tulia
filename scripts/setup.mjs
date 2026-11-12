#!/usr/bin/env node
// `pnpm run setup`: checks the toolchain, installs dependencies, sets git hooks, starts the dev
// database, runs migrations and seeds the demo workspace. Safe to run more than once.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { capture, color, DEV_DATABASE_URL, run, step } from './lib.mjs';

step('Checking tools');
const major = Number(process.versions.node.split('.')[0]);
if (major !== 24) {
  console.error(
    color.red(`Node 24 LTS is required (found ${process.versions.node}). Try: nvm use`),
  );
  process.exit(1);
}
console.log(`  node ${process.versions.node}`);
const pnpm = capture('pnpm', ['-v']);
if (!pnpm.ok) {
  console.error(color.red('pnpm is required. Install it with: corepack enable'));
  process.exit(1);
}
console.log(`  pnpm ${pnpm.out}`);
const docker = capture('docker', ['info', '--format', '{{.ServerVersion}}']);
if (!docker.ok) {
  console.error(
    color.red('Docker is required and must be running (Docker Desktop, OrbStack or Colima).'),
  );
  process.exit(1);
}
console.log(`  docker ${docker.out}`);

step('Installing dependencies');
run('pnpm', ['install', '--frozen-lockfile']);

step('Setting git hooks');
run('git', ['config', 'core.hooksPath', '.githooks'], { allowFailure: true });

step('Starting the development database');
run('docker', ['compose', '-f', 'deploy/docker-compose.dev.yml', 'up', '-d', '--wait']);

if (existsSync('apps/cli/src/index.ts')) {
  const env = {
    DATABASE_URL: process.env.DATABASE_URL ?? DEV_DATABASE_URL,
    KEELSON_DATA_DIR: resolve('.keelson-data'),
  };
  step('Running migrations');
  run('pnpm', ['--filter', '@keelson/cli', 'exec', 'tsx', 'src/index.ts', 'migrate'], { env });
  step('Seeding the demo workspace');
  run('pnpm', ['--filter', '@keelson/cli', 'exec', 'tsx', 'src/index.ts', 'seed-demo'], { env });
}

console.log(
  `\n${color.green('✓ Ready.')} Next: ${color.bold('pnpm dev')} and open http://localhost:5173`,
);
