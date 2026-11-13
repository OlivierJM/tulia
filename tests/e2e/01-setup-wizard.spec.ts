import { expect, test } from '@playwright/test';
import { expectAccessible, OWNER, resetAuth, SETUP_TOKEN } from './helpers';

test.beforeAll(() => resetAuth());

test('first-run wizard creates the owner and lands on the fleet', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup/);
  await page.goto(`/setup?token=${SETUP_TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible();
  await expectAccessible(page);

  await page.getByLabel('Workspace name').fill(OWNER.workspace);
  await page.getByLabel('Your name').fill(OWNER.name);
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByLabel(/Load demo data/).check();
  await page.getByRole('button', { name: 'Create workspace' }).click();

  await expect(page.getByRole('heading', { name: 'Connect AWS' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: /Connect GitHub/ })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Add your first server' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Skip for now' }).click();

  await expect(page).toHaveURL(/\/servers/);
  await expect(page.getByRole('link', { name: 'sekela-staging-bitnami' })).toBeVisible();
});
