#!/usr/bin/env node
// `pnpm e2e`: Playwright + axe against the demo workspace (fake integrations, throwaway Postgres).
import { existsSync } from 'node:fs';
import { color, run, step } from './lib.mjs';

if (!existsSync('tests/e2e/playwright.config.ts')) {
  console.log(color.dim('No E2E suite yet.'));
  process.exit(0);
}
step('Installing Playwright browser (chromium)');
run('pnpm', ['exec', 'playwright', 'install', 'chromium']);
step('Running Playwright');
run('pnpm', ['exec', 'playwright', 'test', '-c', 'tests/e2e/playwright.config.ts']);
