import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';
import { login } from './helpers';

/**
 * Stores a screenshot of each main page in docs/screenshots/ (used in the README).
 * Only runs with KEELSON_SCREENSHOTS=1 (`pnpm screenshots`) so normal E2E runs keep the tree clean.
 */
const pages: { name: string; path: string }[] = [
  { name: 'overview', path: '/' },
  { name: 'fleet', path: '/fleet' },
  { name: 'server', path: '/fleet' },
  { name: 'settings', path: '/settings?tab=connections' },
  { name: 'audit', path: '/audit' },
  { name: 'operations', path: '/operations' },
  { name: 'runs', path: '/runs' },
  { name: 'policies', path: '/policies' },
  { name: 'findings', path: '/findings' },
  { name: 'migrations', path: '/migrations' },
  { name: 'approvals', path: '/approvals' },
  { name: 'migration', path: '/migrations' },
];

test.describe('screenshots', () => {
  test.skip(process.env.KEELSON_SCREENSHOTS !== '1', 'set KEELSON_SCREENSHOTS=1 to refresh');
  const dir = join(import.meta.dirname, '../../docs/screenshots');
  mkdirSync(dir, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    for (const p of pages) {
      test(`${p.name} (${scheme})`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await login(page);
        await page.goto(p.path);
        if (p.name === 'server')
          await page.getByRole('link', { name: 'sekela-staging-bitnami' }).click();
        if (p.name === 'migration')
          await page.getByRole('link', { name: /Sekela staging to Nginx/ }).click();
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: join(dir, `${p.name}-${scheme}.png`) });
      });
    }
  }
});
