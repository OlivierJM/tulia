import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';

/**
 * Stores a screenshot of each main page in docs/screenshots/ (used in the README).
 * Only runs with KEELSON_SCREENSHOTS=1 (`pnpm screenshots`) so normal E2E runs keep the tree clean.
 */
const pages: { name: string; path: string }[] = [{ name: 'overview', path: '/' }];

test.describe('screenshots', () => {
  test.skip(process.env.KEELSON_SCREENSHOTS !== '1', 'set KEELSON_SCREENSHOTS=1 to refresh');
  const dir = join(import.meta.dirname, '../../docs/screenshots');
  mkdirSync(dir, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    for (const p of pages) {
      test(`${p.name} (${scheme})`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await page.goto(p.path);
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: join(dir, `${p.name}-${scheme}.png`) });
      });
    }
  }
});
