import { expect, test } from '@playwright/test';
import { expectAccessible, login } from './helpers';

const pages = [
  { path: '/', heading: 'Overview' },
  { path: '/fleet', heading: 'Fleet' },
  { path: '/audit', heading: 'Audit log' },
  { path: '/settings', heading: 'Settings' },
  { path: '/settings?tab=members', heading: 'Settings' },
  { path: '/settings?tab=connections', heading: 'Settings' },
  { path: '/settings?tab=ssh-keys', heading: 'Settings' },
  { path: '/settings?tab=secrets', heading: 'Settings' },
  { path: '/settings?tab=notifications', heading: 'Settings' },
  { path: '/settings?tab=system', heading: 'Settings' },
];

test.beforeEach(async ({ page }) => {
  await login(page);
});

for (const scheme of ['light', 'dark'] as const) {
  for (const p of pages) {
    test(`${p.path} renders accessibly in ${scheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(p.path);
      await expect(page.getByRole('heading', { level: 1, name: p.heading })).toBeVisible();
      await page.waitForLoadState('networkidle');
      const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      expect(bg === 'rgb(255, 255, 255)').toBe(scheme === 'light');
      await expectAccessible(page);
    });
  }
}

test('server detail shows findings and activity', async ({ page }) => {
  await page.goto('/fleet');
  await page.getByRole('link', { name: 'reports-worker' }).click();
  await page.getByRole('tab', { name: /Findings/ }).click();
  await expect(page.getByText('PHP 8.3.35 is below the security floor')).toBeVisible();
  await expectAccessible(page);
});

test('command palette opens with the keyboard', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByPlaceholder('Search pages, servers and actions…')).toBeVisible();
});
