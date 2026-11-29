import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { expectAccessible, login } from './helpers';

// Uses crm-bitnami, added and scanned in 04-discovery.
test('back up a database from the server page, approve it and download it', async ({ page }) => {
  await login(page);
  await page.goto('/servers');
  await page.getByRole('link', { name: 'crm-bitnami' }).click();
  const serverUrl = page.url();
  await page.getByRole('button', { name: 'Back up database' }).click();
  const dialog = page.getByRole('dialog', { name: 'Back up sekela' });
  await expect(dialog.getByText(/scratch database/)).toBeVisible();
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Request approval' }).click();
  await expect(
    page.getByText(/Waiting for approval: Back up sekela on crm-bitnami/).first(),
  ).toBeVisible();

  await page.goto('/approvals');
  await page.getByRole('button', { name: /crm-bitnami/ }).click();
  await expectAccessible(page);
  // Wait for the decision: navigating away at once could abort the request.
  const decided = page.waitForResponse((r) => r.url().endsWith('/decide'));
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  expect((await decided).status()).toBe(200);

  await page.goto(serverUrl);
  const list = page.getByRole('list', { name: 'Database backups' });
  await expect(list.getByText('Verified', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expectAccessible(page);
  await list.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('backups.png') });
  const started = page.waitForEvent('download');
  await list.getByRole('link', { name: 'Download' }).click();
  const download = await started;
  expect(download.suggestedFilename()).toMatch(/^crm-bitnami-sekela-\d{8}-\d{6}\.sql\.gz$/);
  expect(readFileSync(await download.path()).length).toBeGreaterThan(0);
});
