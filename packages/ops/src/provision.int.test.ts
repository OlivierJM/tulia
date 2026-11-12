import { runSteps, secrets } from '@keelson/db';
import { serverProfileSpecSchema } from '@keelson/shared';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { profileTemplate } from './profiles';
import { type SshContainer, startSshContainer } from './testing';
import { type OpsHarness, startOpsHarness } from './testing-env';

let box: SshContainer;
let h: OpsHarness;
let runState = '';
const p = serverProfileSpecSchema.parse(profileTemplate('sekela-staging'));

beforeAll(async () => {
  box = await startSshContainer('ubuntu-target', { privileged: true });
  h = await startOpsHarness({ target: box }, { source: 'target', target: 'target' });
  const steps = [
    {
      stepKey: 'base',
      operationId: 'PROVISION_BASE',
      input: { timezone: 'UTC', swapIfRamBelowMb: 2048 },
    },
    {
      stepKey: 'php',
      operationId: 'INSTALL_PHP',
      input: {
        version: p.runtime.phpVersion,
        extensions: p.runtime.extensions,
        ini: p.runtime.phpIni,
        webUser: 'www-data',
        fpmSocket: p.runtime.fpmSocket,
        profileName: p.name,
      },
    },
    { stepKey: 'policy', operationId: 'CHECK_PHP_POLICY', input: { failIfNonCompliant: true } },
    {
      stepKey: 'db',
      operationId: 'INSTALL_DATABASE',
      input: { engine: 'mariadb', version: '10.11', name: 'sekela', appUser: 'sekela_app' },
    },
    {
      stepKey: 'user',
      operationId: 'CREATE_DEPLOY_USER',
      input: { user: 'deploy', group: 'www-data', baseDirectory: '/var/www/sekela' },
    },
    {
      stepKey: 'sudo',
      operationId: 'WRITE_SUDOERS',
      input: { user: 'deploy', commands: p.sudoAllowlist, profileName: p.name },
    },
    {
      stepKey: 'nginx',
      operationId: 'WRITE_NGINX_SITE',
      input: {
        domain: p.instance.domain,
        baseDirectory: '/var/www/sekela',
        fpmSocket: p.runtime.fpmSocket,
        uploadLimit: '40M',
        profileName: p.name,
      },
    },
    {
      stepKey: 'cron',
      operationId: 'INSTALL_SCHEDULER',
      input: { user: 'deploy', baseDirectory: '/var/www/sekela', phpExecutable: 'php8.3' },
    },
    {
      stepKey: 'logs',
      operationId: 'WRITE_LOGROTATE',
      input: {
        baseDirectory: '/var/www/sekela',
        owner: 'deploy',
        group: 'www-data',
        profileName: p.name,
      },
    },
  ];
  const r = await h.run(
    'Prepare target',
    steps.map((s) => ({ ...s, serverId: null, role: 'target' as const })),
  );
  const rows = await h.t.db
    .select()
    .from(runSteps)
    .where(eq(runSteps.runId, r.id))
    .orderBy(asc(runSteps.position));
  runState = `${r.state}: ${rows.map((s) => `${s.stepKey}=${s.status}${s.error ? ` (${s.error})` : ''}`).join(', ')}`;
}, 1_800_000);

afterAll(async () => {
  await Promise.all([h?.stop(), box?.stop()]);
});

describe('target provisioning on a container (Phase 5 acceptance)', () => {
  it('runs every provisioning step', () => {
    expect(runState, runState).toMatch(/^succeeded/);
  });

  it('installs PHP at or above the security floor', async () => {
    const v = (await box.sh("php8.3 -r 'echo PHP_VERSION;'")).output.trim();
    const [maj, min, patch] = v.split('.').map(Number);
    expect(maj).toBe(8);
    expect(min).toBe(3);
    expect(patch).toBeGreaterThanOrEqual(36);
  });

  it('passes nginx -t and serves PHP through FPM as www-data', async () => {
    expect((await box.sh('nginx -t 2>&1')).output).toMatch(/syntax is ok[\s\S]*test is successful/);
    await box.sh(
      'install -d -m 2775 -o deploy -g www-data /var/www/sekela/releases/0/public && printf \'<?php echo "keelson-" . posix_getpwuid(posix_geteuid())["name"];\' > /var/www/sekela/releases/0/public/index.php && ln -sfn /var/www/sekela/releases/0 /var/www/sekela/current',
    );
    const res = await box.sh(
      'curl -sk --resolve testapi.sekela.app:443:127.0.0.1 https://testapi.sekela.app/',
    );
    expect(res.output).toBe('keelson-www-data');
    const http = await box.sh(
      "curl -s -o /dev/null -w '%{http_code}' --resolve testapi.sekela.app:80:127.0.0.1 http://testapi.sekela.app/",
    );
    expect(http.output).toBe('301');
  });

  it('disables password SSH and root login', async () => {
    const t = (
      await box.sh('sshd -T 2>/dev/null | grep -E "^(passwordauthentication|permitrootlogin) "')
    ).output;
    expect(t).toContain('passwordauthentication no');
    expect(t).toContain('permitrootlogin no');
  });

  it('lets ufw allow only 22, 80 and 443', async () => {
    const rules = (await box.sh("ufw show added 2>/dev/null | grep '^ufw allow' | sort")).output
      .trim()
      .split('\n');
    expect(rules).toEqual(['ufw allow 22/tcp', 'ufw allow 443/tcp', 'ufw allow 80/tcp']);
  });

  it('puts only the allowlist in sudoers', async () => {
    const lines = (
      await box.sh("grep -vE '^(#|$)' /etc/sudoers.d/deploy; stat -c %a /etc/sudoers.d/deploy")
    ).output
      .trim()
      .split('\n');
    expect(lines).toEqual([
      'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl reload php8.3-fpm',
      'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl reload nginx',
      '440',
    ]);
  });

  it('installs the scheduler disabled and the deploy user in the web group', async () => {
    const cron = (await box.sh('crontab -u deploy -l')).output;
    expect(cron).toContain(
      '#KEELSON-SCHEDULER# * * * * * cd /var/www/sekela/current && php8.3 artisan schedule:run',
    );
    expect(cron).not.toMatch(/^\* \* \* \* \*/m);
    expect((await box.sh('id -nG deploy')).output).toContain('www-data');
    expect((await box.sh('stat -c "%a %U:%G" /var/www/sekela')).output.trim()).toBe(
      '2775 deploy:www-data',
    );
  });

  it('creates a least-privilege database user with a stored, encrypted password', async () => {
    const [row] = await h.t.db
      .select()
      .from(secrets)
      .where(eq(secrets.name, 'db-password.target.sekela_app'));
    expect(row).toBeTruthy();
    const pw = await h.vault.decrypt(row!.valueEnc);
    const grants = (
      await box.sh(`MYSQL_PWD='${pw}' mariadb -usekela_app -h127.0.0.1 -N -e 'SHOW GRANTS' 2>&1`)
    ).output;
    expect(grants).toContain('ON `sekela`.*');
    expect(grants).not.toMatch(/ON \*\.\* TO .*ALL PRIVILEGES/);
    const steps = await h.t.db.select().from(runSteps);
    expect(JSON.stringify(steps)).not.toContain(pw);
  });
});
