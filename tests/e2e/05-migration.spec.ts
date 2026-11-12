import { expect, test } from '@playwright/test';
import { expectAccessible, login } from './helpers';

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('policies page shows the PHP floors and compliance', async ({ page }) => {
  await page.goto('/policies');
  await expect(page.getByRole('cell', { name: '8.3.36' }).first()).toBeVisible();
  await expect(page.getByText(/CVE-2026-109618/)).toBeVisible();
  await expectAccessible(page);
});

test('new migration wizard → plan review → request approval → approve', async ({ page }) => {
  await page.goto('/migrations');
  await expectAccessible(page);
  await page.getByRole('link', { name: 'New migration' }).first().click();

  await page.getByRole('button', { name: /sekela-staging-bitnami/ }).click();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  await page.getByLabel('New server name').fill('sekela-staging-e2e');
  await page.getByLabel('Server profile').selectOption({ label: 'sekela-staging (v1, PHP 8.3)' });
  await expect(page.getByText(/Estimated cost/)).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('heading', { name: /Laravel release pipeline/ })).toBeVisible();
  await page.getByRole('button', { name: 'Generate plan' }).click();

  await expect(page.getByText('Target PHP 8.3')).toBeVisible();
  await expect(page.getByText(/lcobucci\/jwt requires/).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Prepare target' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  await page.getByRole('button', { name: 'Request approvals' }).click();
  await expect(page).toHaveURL(/\/migrations\/[0-9a-f-]+$/);
  await expect(page.getByRole('list', { name: 'Migration stages' })).toBeVisible();
  await expectAccessible(page);

  await page.goto('/approvals');
  await page.getByRole('button', { name: /Plan version 1.*sekela-staging-e2e/ }).click();
  await expect(page.getByRole('heading', { name: /Approve plan version 1/ })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Approved').first()).toBeVisible();

  // Prepare target: checklist, monthly cost, then a live run that creates the instance.
  await page.goto('/migrations');
  await page
    .getByRole('link', { name: /sekela-staging-e2e/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Next: Prepare target' })).toBeVisible();
  await expect(page.getByText(/estimated \$12 per month/)).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Start Prepare target' }).click();
  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByText('Succeeded').first()).toBeVisible({ timeout: 60_000 });
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Next: Restore' })).toBeVisible();

  const migrationUrl = page.url();

  // Restore pauses for the destructive RESTORE_DATABASE approval with the server name typed.
  await page.getByRole('button', { name: 'Start Restore' }).click();
  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByText('Waiting for approval').first()).toBeVisible({ timeout: 60_000 });
  const runUrl = page.url();
  await page.goto('/approvals');
  await page
    .getByRole('button', { name: /Restore the database.*sekela-staging-e2e/ })
    .first()
    .click();
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeDisabled();
  await page
    .getByLabel(/Type the server name to approve \(sekela-staging-e2e\)/)
    .fill('sekela-staging-e2e');
  await expectAccessible(page);
  await approve.click();
  await page.goto(runUrl);
  await expect(page.getByText('Succeeded').first()).toBeVisible({ timeout: 60_000 });

  // Rehearse: the kit's pipeline change set opens a PR only with the repo name typed.
  await page.goto(migrationUrl);
  await expect(page.getByRole('heading', { name: 'Next: Rehearse' })).toBeVisible();
  await expect(page.getByText('0 of 2 passed', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Open pull request' }).first().click();
  const openPr = page.getByRole('dialog').getByRole('button', { name: 'Open pull request' });
  await expect(openPr).toBeDisabled();
  await page
    .getByLabel(/Type the repository name to confirm/)
    .fill('Support-Education/sekela_backend');
  await expectAccessible(page);
  await openPr.click();
  await expect(page.getByRole('link', { name: /Pull request #\d+/ }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Start Rehearse' }).click();
  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByText('Succeeded').first()).toBeVisible({ timeout: 60_000 });
  await page.goBack();
  await expect(page.getByText('2 of 2 passed', { exact: false })).toBeVisible();
  await expect(page.getByText('cutover is unlocked', { exact: false })).toBeVisible();
  await expect(page.getByText('Rehearsal 2', { exact: true })).toBeVisible();
  await expectAccessible(page);
});

test('approvals inbox works on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/approvals');
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow).toBe(false);
  await expectAccessible(page);
});

test('demo migration shows the restore stage, backups and a waiting run', async ({ page }) => {
  await page.goto('/migrations');
  await page.getByRole('link', { name: /Sekela staging to Nginx/ }).click();
  await expect(page.getByRole('heading', { name: 'Backups' })).toBeVisible();
  await expect(page.getByText('Database dump')).toBeVisible();
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Restore onto sekela-staging' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'Restore onto sekela-staging',
  );
  await expect(page.getByText('Needs approval').first()).toBeVisible();
  await expectAccessible(page);
});
