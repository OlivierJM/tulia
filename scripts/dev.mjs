#!/usr/bin/env node
// `pnpm dev`: api + worker + web with hot reload against the dev database.
import { resolve } from 'node:path';
import { DEV_DATABASE_URL, runParallel } from './lib.mjs';

const env = {
  DATABASE_URL: process.env.DATABASE_URL ?? DEV_DATABASE_URL,
  // Absolute, so api, worker and the CLI share one master key whatever their working directory.
  KEELSON_DATA_DIR: resolve(process.env.KEELSON_DATA_DIR ?? '.keelson-data'),
  KEELSON_FAKE_INTEGRATIONS: process.env.KEELSON_FAKE_INTEGRATIONS ?? '1',
  NODE_ENV: 'development',
};

runParallel([
  { name: 'api', cmd: 'pnpm', args: ['--filter', '@keelson/api', 'dev'], env },
  { name: 'worker', cmd: 'pnpm', args: ['--filter', '@keelson/worker', 'dev'], env },
  { name: 'web', cmd: 'pnpm', args: ['--filter', '@keelson/web', 'dev'], env },
]);
