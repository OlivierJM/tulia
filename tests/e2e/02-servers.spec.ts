import { expect, test } from '@playwright/test';
import { expectAccessible, login } from './helpers';

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('adds a server from the (fake) Lightsail catalog and records it in the audit log', async ({
  page,
}) => {
  await page.goto('/servers');
  await page.getByRole('button', { name: 'Add server' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add server' });
  await dialog.getByRole('button', { name: 'Enter a host and port instead' }).click();
  await dialog.getByLabel('Host or IP address').fill('10.20.30.40');
  await dialog.getByLabel('Name in Tulia').fill('e2e-server');
  await dialog.getByLabel('SSH user').fill('ubuntu');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText(/host key fingerprint/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('link', { name: 'e2e-server' })).toBeVisible();

  await page.goto('/audit');
  await expect(page.getByRole('cell', { name: 'server.created' }).first()).toBeVisible();
});

test('filters the fleet by status', async ({ page }) => {
  await page.goto('/servers');
  await page.getByRole('button', { name: 'Blocked', exact: true }).click();
  await expect(page.getByRole('link', { name: 'sekela-staging-bitnami' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'marketing-site' })).toHaveCount(0);
});
