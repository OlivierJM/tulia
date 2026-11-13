#!/usr/bin/env node
// Starts Tulia for Playwright: builds web + api, ensures the dev Postgres is up, recreates a
// dedicated `tulia_e2e` database, then runs the bundled API (which serves the web app) with the demo
// workspace and fake integrations. Playwright stops this process when the run ends.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const port = process.env.TULIA_E2E_PORT ?? '18181';
const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

sh('pnpm', ['--filter', '@tulia/web', 'build']);
sh('pnpm', ['--filter', '@tulia/api', 'build']);
sh('docker', ['compose', '-f', 'deploy/docker-compose.dev.yml', 'up', '-d', '--wait']);
const psqlArgs = (sql) => [
  'compose',
  '-f',
  'deploy/docker-compose.dev.yml',
  'exec',
  '-T',
  'postgres',
  'psql',
  '-U',
  'tulia',
  '-d',
  'postgres',
  '-c',
  sql,
];
// On a fresh volume the Postgres image reports healthy during its first-time init and then restarts,
// so the first connection can fail. Retry for up to 30 s before giving up.
const psql = (sql) => {
  for (let i = 0; i < 30; i++) {
    const r = spawnSync('docker', psqlArgs(sql), { stdio: i === 29 ? 'inherit' : 'pipe' });
    if (r.status === 0) return;
    spawnSync('sleep', ['1']);
  }
  process.exit(1);
};
psql('DROP DATABASE IF EXISTS tulia_e2e WITH (FORCE)');
psql('CREATE DATABASE tulia_e2e');

import { rmSync } from 'node:fs';

rmSync('.tulia-data/e2e', { recursive: true, force: true });
const env = {
  ...process.env,
  NODE_ENV: 'production',
  PORT: port,
  HOST: '127.0.0.1',
  DATABASE_URL: 'postgres://tulia:tulia@127.0.0.1:54329/tulia_e2e',
  TULIA_DATA_DIR: '.tulia-data/e2e',
  TULIA_WEB_DIR: 'apps/web/dist',
  TULIA_DEMO: '0',
  TULIA_SETUP_TOKEN: 'e2e-setup-token-0123456789',
  TULIA_FAKE_INTEGRATIONS: '1',
  // The simulated AI advisor (no model is called in fake mode).
  TULIA_AI_ADVISOR: '1',
  TULIA_LOG_LEVEL: 'warn',
};
if (existsSync('apps/api/dist/cli.js')) {
  sh('node', ['apps/api/dist/cli.js', 'migrate'], { env });
}
const child = spawn('node', ['apps/api/dist/supervisor.js'], { stdio: 'inherit', env });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 0));
