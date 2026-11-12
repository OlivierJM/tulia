#!/usr/bin/env node
// `pnpm dev`: api + worker + web with hot reload against the dev database.
import { resolve } from 'node:path';
import { DEV_DATABASE_URL, runParallel } from './lib.mjs';

const env = {
  DATABASE_URL: process.env.DATABASE_URL ?? DEV_DATABASE_URL,
  // Absolute, so api, worker and the CLI share one master key whatever their working directory.
  TULIA_DATA_DIR: resolve(process.env.TULIA_DATA_DIR ?? '.tulia-data'),
  TULIA_FAKE_INTEGRATIONS: process.env.TULIA_FAKE_INTEGRATIONS ?? '1',
  NODE_ENV: 'development',
};

runParallel([
  { name: 'api', cmd: 'pnpm', args: ['--filter', '@tulia/api', 'dev'], env },
  { name: 'worker', cmd: 'pnpm', args: ['--filter', '@tulia/worker', 'dev'], env },
  { name: 'web', cmd: 'pnpm', args: ['--filter', '@tulia/web', 'dev'], env },
]);
