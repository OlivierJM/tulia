/**
 * Managing the PHP branches installed on a server (server actions, outside migrations): which branch
 * the php command runs, and removing branches nothing uses.
 */
import { servers } from '@tulia/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { need, results } from './results';
import { type AnyOperation, defineOperation } from './types';

const branch = z.string().regex(/^[5-8]\.\d$/);

export const SET_PHP_DEFAULT = defineOperation({
  id: 'SET_PHP_DEFAULT',
  title: 'Make a PHP version the default',
  description:
    'Points the php command (and phar, phpize, php-config) at an installed PHP branch and blocks every other branch in apt, so upgrades cannot install a newer PHP or switch the command to it. PHP-FPM and nginx are not changed, so the site keeps the PHP it uses.',
  tier: 'additive',
  kind: 'ssh',
  script: 'php-set-default.sh',
  input: z.object({ version: branch }),
  output: z.object({ version: z.string(), previous: z.string() }),
  timeoutMs: 120_000,
  allowedPaths: ['/etc/apt/preferences.d/tulia-php', '/etc/alternatives'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `php-default:${s?.id}:${i.version}`,
  args: (i) => [i.version],
  parse: (stdout) => {
    const r = results(stdout);
    return { version: need(r, 'version'), previous: r.previous ?? '' };
  },
  persist: async (out, _i, ctx) => {
    await ctx.db
      .update(servers)
      .set({ phpVersion: out.version })
      .where(eq(servers.id, ctx.server!.id));
  },
  changes: (out, i) => [`The php command runs PHP ${out.version} (branch ${i.version})`],
});

export const REMOVE_PHP_BRANCH = defineOperation({
  id: 'REMOVE_PHP_BRANCH',
  title: 'Remove a PHP version',
  description:
    'Purges one PHP branch and the unversioned php-* packages that only pull it in. Refuses while the php command uses that branch, while nginx sends requests to its PHP-FPM, or if removing it would also remove any package that is not PHP.',
  tier: 'destructive',
  kind: 'ssh',
  script: 'php-remove-branch.sh',
  input: z.object({ version: branch }),
  output: z.object({ removed: z.array(z.string()) }),
  timeoutMs: 600_000,
  allowedPaths: ['/etc/php', '/usr/lib/php'],
  privilege: 'root',
  idempotencyKey: (i, s) => `php-remove:${s?.id}:${i.version}`,
  args: (i) => [i.version],
  parse: (stdout) => ({ removed: (results(stdout).removed ?? '').split(' ').filter(Boolean) }),
  changes: (out, i) =>
    out.removed.length ? [`Removed PHP ${i.version}`] : [`PHP ${i.version} was not installed`],
});

export const phpOperations: AnyOperation[] = [SET_PHP_DEFAULT, REMOVE_PHP_BRANCH];
