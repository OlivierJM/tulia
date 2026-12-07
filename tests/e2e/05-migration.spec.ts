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
  // Runs the whole migration (prepare → restore → rehearse → go-live → rollback) in one test.
  test.setTimeout(180_000);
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

  await expect(page.getByText('New server PHP 8.3')).toBeVisible();
  await expect(page.getByText(/lcobucci\/jwt requires/).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Set up new server' })).toBeVisible();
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

  // Set up new server: checklist, monthly cost, then a live run that creates the instance.
  await page.goto('/migrations');
  await page
    .getByRole('link', { name: /sekela-staging-e2e/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Next: Set up new server' })).toBeVisible();
  await expect(page.getByText(/estimated \$5 per month/)).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Set up the new server' }).click();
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

  // Test deploys: the deploy script change set opens a PR only with the repo name typed.
  await page.goto(migrationUrl);
  await expect(page.getByRole('heading', { name: 'Next: Test deploys' })).toBeVisible();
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

  await page.getByRole('button', { name: 'Run test deploys' }).click();
  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByText('Succeeded').first()).toBeVisible({ timeout: 60_000 });
  await page.goBack();
  await expect(page.getByText('2 of 2 passed', { exact: false })).toBeVisible();
  await expect(page.getByText('go-live is unlocked', { exact: false })).toBeVisible();
  await expect(page.getByText('Test deploy 2', { exact: true })).toBeVisible();
  await expectAccessible(page);

  // Go live: the readiness checklist must be green; the go-live and rollback approvals are missing.
  await expect(page.getByRole('heading', { name: 'Next: Go live' })).toBeVisible();
  const preflight = page.getByRole('list', { name: 'Readiness checklist' });
  await expect(preflight.getByText('(not ready)')).toHaveCount(2);
  await expect(preflight.getByText('Old and new servers compared')).toBeVisible();
  const comparison = page.getByRole('region', { name: 'Server comparison' });
  await expect(comparison.getByText('No differences.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Go live' })).toBeDisabled();
  const approvals: [RegExp, string][] = [
    [/Go live on the new server.*sekela-staging-e2e/, 'sekela-staging-e2e'],
    [/Restore the final dump.*sekela-staging-e2e/, 'sekela-staging-e2e'],
    [/Roll back to the old server.*sekela-staging-bitnami/, 'sekela-staging-bitnami'],
  ];
  for (const [name, server] of approvals) {
    await page.goto('/approvals');
    // The demo migration in this workspace has its own pending rollback approval.
    const mine = page
      .getByRole('button', { name })
      .filter({ hasNotText: 'Sekela staging to Nginx' });
    await mine.click();
    if (String(name).startsWith('/Go live'))
      await expect(page.getByText(/steps this approval covers/)).toBeVisible();
    await page.getByLabel(/Type the server name to approve/).fill(server);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(mine).toHaveCount(0);
  }
  await page.goto(migrationUrl);
  await expect(preflight.getByText('(ready)')).toHaveCount(7);
  await page.getByRole('button', { name: 'Go live' }).click();
  const startCutover = page.getByRole('dialog').getByRole('button', { name: 'Go live now' });
  await expect(startCutover).toBeDisabled();
  await page.getByLabel(/Type the new server's name/).fill('sekela-staging-e2e');
  await expectAccessible(page);
  await startCutover.click();
  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByText('Succeeded').first()).toBeVisible({ timeout: 60_000 });

  // Roll back stays visible until sign-off, and needs the old server's name.
  await page.goto(migrationUrl);
  await expect(page.getByText('Live on sekela-staging-e2e')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Next: Monitor' })).toBeVisible();
  await page.getByRole('button', { name: 'Roll back' }).click();
  const rollbackNow = page.getByRole('button', { name: 'Roll back now' });
  await expect(rollbackNow).toBeDisabled();
  await page.getByLabel(/Type the old server's name/).fill('sekela-staging-bitnami');
  await expectAccessible(page);
  await rollbackNow.click();
  await expect(page).toHaveURL(/\/runs\//);
  await expect(page.getByText('Succeeded').first()).toBeVisible({ timeout: 60_000 });
  await page.goto(migrationUrl);
  await expect(page.getByText('Rolled back to sekela-staging-bitnami')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Next: Go live' })).toBeVisible();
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
