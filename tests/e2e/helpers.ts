import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

const stateFile = join(import.meta.dirname, '../../test-results/.auth/owner.json');

/** Forget the saved session (the stack is recreated for each run). */
export function resetAuth() {
  rmSync(stateFile, { force: true });
}

export const OWNER = {
  workspace: 'Sekela',
  name: 'Olive Owner',
  email: 'owner@sekela.test',
  password: 'e2e owner passphrase 42',
};
export const SETUP_TOKEN = 'e2e-setup-token-0123456789';

/**
 * Signs in once per run and reuses the session cookie afterwards, so the suite stays under the
 * login rate limit (10 attempts per minute) like a real user would.
 */
export async function login(page: Page) {
  if (existsSync(stateFile)) {
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    await page.context().addCookies(state.cookies);
    await page.goto('/');
    const ok = await page
      .getByRole('navigation', { name: 'Main navigation' })
      .waitFor({ timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (ok) return;
  }
  await page.goto('/login');
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  mkdirSync(join(stateFile, '..'), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(await page.context().storageState()));
}

/** Zero serious or critical axe violations (WCAG 2.2 AA). */
export async function expectAccessible(page: Page) {
  const result = await new AxeBuilder({ page })
    // Toasts fade in and out; axe would measure contrast mid-animation. Their colours use the design tokens.
    .exclude('[data-sonner-toaster]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const serious = result.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    serious.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target).slice(0, 3) })),
  ).toEqual([]);
}
