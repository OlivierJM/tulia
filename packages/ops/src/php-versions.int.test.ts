import { runSteps } from '@tulia/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type SshContainer, startSshContainer } from './testing';
import { type OpsHarness, startOpsHarness } from './testing-env';

/**
 * Managing PHP branches on a server (SET_PHP_DEFAULT, REMOVE_PHP_BRANCH) on a real Ubuntu container
 * with PHP from ppa:ondrej/php. It reproduces the state seen on a new server: 8.3 installed by
 * Tulia, then 8.6 pulled in later and taking over the php command.
 */
let box: SshContainer;
let h: OpsHarness;

async function stepError(runId: string) {
  const steps = await h.t.db.select().from(runSteps).where(eq(runSteps.runId, runId));
  return steps.map((s) => s.error ?? '').join('\n');
}

const run = (title: string, operationId: string, input: Record<string, unknown>) =>
  h.run(title, [
    {
      stepKey: operationId.toLowerCase(),
      operationId,
      role: 'target',
      serverId: h.serverIds.target!,
      input,
    },
  ]);

beforeAll(async () => {
  box = await startSshContainer('ubuntu-target', { privileged: true });
  h = await startOpsHarness({ target: box }, { source: 'target', target: 'target' });
  const installed = await run('Install PHP 8.3', 'INSTALL_PHP', {
    version: '8.3',
    extensions: ['fpm', 'cli'],
    profileName: 'test',
  });
  expect(installed.state, await stepError(installed.id)).toBe('succeeded');
  // What happened overnight: another branch arrives and the php command follows the newest one.
  const drifted = await box.sh(
    'rm -f /etc/apt/preferences.d/tulia-php && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends php8.6-cli php8.6-fpm >/dev/null 2>&1 && update-alternatives --auto php >/dev/null 2>&1 && readlink -f /usr/bin/php',
  );
  expect(drifted.output.trim()).toBe('/usr/bin/php8.6');
  await h.approveIndividually(['remove_php_branch']);
}, 1_800_000);

afterAll(async () => {
  await h?.stop();
  await box?.stop();
});

describe('PHP versions on a server', () => {
  it('makes the chosen branch the php command again and blocks other branches', async () => {
    const r = await run('Make 8.3 the default', 'SET_PHP_DEFAULT', { version: '8.3' });
    expect(r.state, await stepError(r.id)).toBe('succeeded');
    expect((await box.sh('readlink -f /usr/bin/php')).output.trim()).toBe('/usr/bin/php8.3');
    expect((await box.sh('update-alternatives --query php')).output).toMatch(/^Status: manual$/m);
    expect((await box.sh('apt-cache policy php8.6-cli')).output).toMatch(/Candidate: \(none\)/);
  });

  it('refuses to make a branch the default when it is not installed', async () => {
    const r = await run('Make 8.4 the default', 'SET_PHP_DEFAULT', { version: '8.4' });
    expect(r.state).toBe('failed');
    expect(await stepError(r.id)).toContain('PHP 8.4 is not installed');
  });

  it('refuses to remove the default branch', async () => {
    await h.approveIndividually(['remove_php_branch']);
    const r = await run('Remove 8.3', 'REMOVE_PHP_BRANCH', { version: '8.3' });
    expect(r.state).toBe('failed');
    expect(await stepError(r.id)).toContain('the php command uses it');
    expect((await box.sh('test -x /usr/bin/php8.3 && echo yes')).output.trim()).toBe('yes');
  });

  it('refuses to remove a branch nginx sends requests to', async () => {
    await box.sh(
      "mkdir -p /etc/nginx/sites-enabled && printf 'server { location ~ \\\\.php$ { fastcgi_pass unix:/run/php/php8.6-fpm.sock; } }\\n' > /etc/nginx/sites-enabled/tulia-test",
    );
    await h.approveIndividually(['remove_php_branch']);
    const r = await run('Remove 8.6', 'REMOVE_PHP_BRANCH', { version: '8.6' });
    expect(r.state).toBe('failed');
    expect(await stepError(r.id)).toContain('nginx');
    expect((await box.sh('test -x /usr/bin/php8.6 && echo yes')).output.trim()).toBe('yes');
    await box.sh('rm -f /etc/nginx/sites-enabled/tulia-test');
  });

  it('removes another branch and leaves the default working', async () => {
    await h.approveIndividually(['remove_php_branch']);
    const r = await run('Remove 8.6', 'REMOVE_PHP_BRANCH', { version: '8.6' });
    expect(r.state, await stepError(r.id)).toBe('succeeded');
    expect(
      (await box.sh("dpkg -l 'php8.6*' 2>/dev/null | grep -c '^ii' || true")).output.trim(),
    ).toBe('0');
    expect(
      (await box.sh('php -r \'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;\'')).output.trim(),
    ).toBe('8.3');
  });
});
