import { expect, test } from '@playwright/test';
import { expectAccessible, login } from './helpers';

const pages = [
  { path: '/', heading: 'Overview' },
  { path: '/servers', heading: 'Servers' },
  { path: '/findings', heading: 'Findings' },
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
  await page.goto('/servers');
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

test('overview tiles lead to filtered lists, and findings export as CSV', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'High', exact: true }).click();
  await expect(page).toHaveURL(/\/findings\?severity=high/);
  await expect(page.getByRole('heading', { level: 1, name: 'Findings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'High', pressed: true })).toBeVisible();
  const csv = page.getByRole('link', { name: 'Export CSV' });
  await expect(csv).toHaveAttribute('href', /findings\.csv\?status=open&severity=high/);
  const res = await page.request.get((await csv.getAttribute('href'))!);
  expect(res.headers()['content-type']).toContain('text/csv');
  expect((await res.text()).split('\n')[0]).toContain('"severity"');

  await page.goto('/');
  await page.getByRole('link', { name: 'Below the PHP floor or end of life' }).click();
  await expect(page).toHaveURL(/policy=non_compliant/);
  await expect(page.getByRole('button', { name: /PHP policy: non compliant/ })).toBeVisible();
  await expectAccessible(page);
});

test('the bell lists pending approvals and notifications', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^Notifications:/ }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: /Pending approvals/ })).toBeVisible();
  await expectAccessible(page);
  await menu.getByRole('menuitem', { name: /Pending approvals/ }).click();
  await expect(page).toHaveURL(/\/approvals/);
});

test('the optional AI advisor explains a finding once an owner switches it on', async ({
  page,
}) => {
  await page.goto('/findings');
  await expect(page.getByRole('heading', { level: 1, name: 'Findings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Explain' })).toHaveCount(0);
  await page.goto('/settings');
  const toggle = page.getByLabel('Explain findings with the AI advisor');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();
  await page.goto('/findings');
  await page.getByRole('button', { name: 'Explain' }).first().click();
  const panel = page.getByRole('region', { name: 'Advisor explanation' }).first();
  await expect(panel.getByText(/simulated explanation/)).toBeVisible();
  await expect(panel.getByText(/Tulia never runs them/)).toBeVisible();
  await expectAccessible(page);
  await page.goto('/settings');
  await page.getByLabel('Explain findings with the AI advisor').uncheck();
});

test('old /fleet links redirect to Servers', async ({ page }) => {
  await page.goto('/fleet');
  await expect(page).toHaveURL(/\/servers/);
  await expect(page.getByRole('heading', { level: 1, name: 'Servers' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Servers' }).first()).toBeVisible();
});
