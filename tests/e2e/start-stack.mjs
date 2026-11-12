#!/usr/bin/env node
// Starts Keelson for Playwright: builds web + api, ensures the dev Postgres is up, recreates a
// dedicated `keelson_e2e` database, then runs the bundled API (which serves the web app) with the demo
// workspace and fake integrations. Playwright stops this process when the run ends.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const port = process.env.KEELSON_E2E_PORT ?? '18181';
const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

sh('pnpm', ['--filter', '@keelson/web', 'build']);
sh('pnpm', ['--filter', '@keelson/api', 'build']);
sh('docker', ['compose', '-f', 'deploy/docker-compose.dev.yml', 'up', '-d', '--wait']);
const psql = (sql) =>
  sh('docker', [
    'compose',
    '-f',
    'deploy/docker-compose.dev.yml',
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    'keelson',
    '-d',
    'postgres',
    '-c',
    sql,
  ]);
psql('DROP DATABASE IF EXISTS keelson_e2e WITH (FORCE)');
psql('CREATE DATABASE keelson_e2e');

import { rmSync } from 'node:fs';

rmSync('.keelson-data/e2e', { recursive: true, force: true });
const env = {
  ...process.env,
  NODE_ENV: 'production',
  PORT: port,
  HOST: '127.0.0.1',
  DATABASE_URL: 'postgres://keelson:keelson@127.0.0.1:54329/keelson_e2e',
  KEELSON_DATA_DIR: '.keelson-data/e2e',
  KEELSON_WEB_DIR: 'apps/web/dist',
  KEELSON_DEMO: '0',
  KEELSON_SETUP_TOKEN: 'e2e-setup-token-0123456789',
  KEELSON_FAKE_INTEGRATIONS: '1',
  // The simulated AI advisor (no model is called in fake mode).
  KEELSON_AI_ADVISOR: '1',
  KEELSON_LOG_LEVEL: 'warn',
};
if (existsSync('apps/api/dist/cli.js')) {
  sh('node', ['apps/api/dist/cli.js', 'migrate'], { env });
}
const child = spawn('node', ['apps/api/dist/supervisor.js'], { stdio: 'inherit', env });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 0));
