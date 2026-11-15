import { expect, test } from '@playwright/test';
import { generateEd25519 } from '@tulia/ops';
import { expectAccessible, login } from './helpers';

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('add server in three steps, confirm its identity, scan and see setup issues', async ({
  page,
}) => {
  await page.goto('/servers');
  await page.getByRole('button', { name: 'Add server' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add server' });
  await dialog.getByRole('button', { name: 'Enter a host and port instead' }).click();
  await dialog.getByLabel('Host or IP address').fill('10.20.30.41');
  await dialog.getByLabel('Name in Tulia').fill('crm-bitnami');
  await dialog.getByLabel('SSH user').fill('bitnami');
  await dialog.getByRole('button', { name: 'Continue' }).click();

  await expect(dialog.getByText(/host key fingerprint/)).toBeVisible();
  await expect(dialog.getByText(/^SHA256:/)).toBeVisible();
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'It matches, confirm this server' }).click();

  await dialog.getByLabel('SSH key').selectOption({ label: 'Add a new key…' });
  await dialog.getByLabel('Key name').fill('crm-key');
  await dialog.getByLabel('Private key').fill(generateEd25519('e2e').privateKey);
  await dialog.getByRole('button', { name: 'Save key and run a scan' }).click();

  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Scan crm-bitnami');
  await expect(page.getByText('Succeeded').first()).toBeVisible({ timeout: 30_000 });
  await expectAccessible(page);

  await page.goto('/servers');
  await page.getByRole('link', { name: 'crm-bitnami' }).click();
  await page.getByRole('tab', { name: 'Scan results' }).click();
  await page.getByRole('tab', { name: 'Release layout' }).click();
  await expect(page.getByText('/opt/bitnami/nginx/html').first()).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('tab', { name: /Findings/ }).click();
  await expect(page.getByText('World-writable files (chmod -R 777)')).toBeVisible();
  await page.getByRole('button', { name: 'High', exact: true }).click();
  await expect(page.getByText('World-writable files (chmod -R 777)')).toBeVisible();
  await expectAccessible(page);
});

test('operations catalog shows scripts and hashes', async ({ page }) => {
  await page.goto('/operations');
  await expect(page.getByRole('heading', { level: 1, name: 'Operations' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: /Scan app/ }).click();
  await expect(page.getByText(/sha256 [0-9a-f]{64}/)).toBeVisible();
  await expectAccessible(page);
});

test('runs list is accessible', async ({ page }) => {
  await page.goto('/runs');
  await expect(page.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
  await expectAccessible(page);
});
