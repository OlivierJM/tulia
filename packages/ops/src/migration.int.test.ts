import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrations, rehearsals, runSteps, secrets, servers } from '@tulia/db';
import { generateKit } from '@tulia/kit-laravel-release';
import { serverProfileSpecSchema } from '@tulia/shared';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { profileTemplate } from './profiles';
import { type SshContainer, startSshContainer } from './testing';
import { type OpsHarness, startOpsHarness } from './testing-env';

/**
 * The Sekela migration against containers, in order: provision the new server (Phase 5), restore onto it
 * (Phase 6). Later phases extend the same scenario.
 */
let box: SshContainer;
let source: SshContainer;
let h: OpsHarness;
let runState = '';
const p = serverProfileSpecSchema.parse(profileTemplate('sekela-staging'));

beforeAll(async () => {
  [box, source] = await Promise.all([
    startSshContainer('ubuntu-target', { privileged: true }),
    startSshContainer('bitnami-source'),
  ]);
  h = await startOpsHarness({ target: box, source }, { source: 'source', target: 'target' });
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
  await Promise.all([h?.stop(), box?.stop(), source?.stop()]);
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

  it('locks the php command to the profile branch and blocks other branches', async () => {
    // A later install of another branch (an unversioned php-* package pulling the repository's
    // newest PHP) must neither switch /usr/bin/php nor get installed at all.
    expect((await box.sh('readlink -f /usr/bin/php')).output.trim()).toBe('/usr/bin/php8.3');
    expect((await box.sh('update-alternatives --query php')).output).toMatch(/^Status: manual$/m);
    expect((await box.sh('apt-cache policy php8.6-cli')).output).toMatch(/Candidate: \(none\)/);
    expect((await box.sh('apt-cache policy php8.3-cli')).output).not.toMatch(/Candidate: \(none\)/);
  });

  it('passes nginx -t and serves PHP through FPM as www-data', async () => {
    expect((await box.sh('nginx -t 2>&1')).output).toMatch(/syntax is ok[\s\S]*test is successful/);
    await box.sh(
      'install -d -m 2775 -o deploy -g www-data /var/www/sekela/releases/0/public && printf \'<?php echo "tulia-" . posix_getpwuid(posix_geteuid())["name"];\' > /var/www/sekela/releases/0/public/index.php && ln -sfn /var/www/sekela/releases/0 /var/www/sekela/current',
    );
    const res = await box.sh(
      'curl -sk --resolve testapi.sekela.app:443:127.0.0.1 https://testapi.sekela.app/',
    );
    expect(res.output).toBe('tulia-www-data');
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
      '#TULIA-SCHEDULER# * * * * * cd /var/www/sekela/current && php8.3 artisan schedule:run',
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

describe('restore onto the new server (Phase 6 acceptance)', () => {
  let restoreState = '';
  beforeAll(async () => {
    await h.approveIndividually(['restore_database']);
    const env = '/opt/bitnami/nginx/html/.env';
    const r = await h.run('Restore', [
      {
        stepKey: 'backup_database',
        operationId: 'BACKUP_DATABASE',
        serverId: null,
        role: 'source',
        input: { database: 'sekela', envFile: env },
      },
      {
        stepKey: 'backup_files',
        operationId: 'BACKUP_FILES',
        serverId: null,
        role: 'source',
        input: { baseDirectory: '/opt/bitnami/nginx/html' },
      },
      {
        stepKey: 'verify',
        operationId: 'VERIFY_BACKUP',
        serverId: null,
        role: 'source',
        input: { envFile: env },
      },
      {
        stepKey: 'transfer',
        operationId: 'TRANSFER_ARTIFACT',
        serverId: null,
        role: 'target',
        input: {},
      },
      {
        stepKey: 'env',
        operationId: 'TRANSFER_SECRET',
        serverId: null,
        role: 'target',
        input: {
          kind: 'env',
          sourcePath: env,
          path: '/var/www/sekela/.env',
          mode: '640',
          owner: 'deploy:www-data',
          transform: 'env-target',
          transformOptions: {
            database: 'sekela',
            appUser: 'sekela_app',
            baseDirectory: '/var/www/sekela',
            sourceBaseDirectory: '/opt/bitnami/nginx/html',
          },
        },
      },
      {
        stepKey: 'restore_database',
        operationId: 'RESTORE_DATABASE',
        serverId: null,
        role: 'target',
        input: { database: 'sekela' },
      },
      {
        stepKey: 'release',
        operationId: 'RESTORE_RELEASE',
        serverId: null,
        role: 'target',
        input: {
          baseDirectory: '/var/www/sekela',
          sourceRelease: '1113',
          owner: 'deploy',
          group: 'www-data',
        },
      },
      {
        stepKey: 'permissions',
        operationId: 'APPLY_PERMISSIONS',
        serverId: null,
        role: 'target',
        input: { baseDirectory: '/var/www/sekela', owner: 'deploy', group: 'www-data' },
      },
      {
        stepKey: 'health',
        operationId: 'HEALTH_CHECK',
        serverId: null,
        role: 'target',
        input: {
          domain: 'testapi.sekela.app',
          phpExecutable: 'php8.3',
          baseDirectory: '/var/www/sekela',
          webUser: 'www-data',
          deployUser: 'deploy',
        },
      },
    ]);
    const rows = await h.t.db
      .select()
      .from(runSteps)
      .where(eq(runSteps.runId, r.id))
      .orderBy(asc(runSteps.position));
    restoreState = `${r.state}: ${rows.map((s) => `${s.stepKey}=${s.status}${s.error ? ` (${s.error})` : ''}`).join(', ')}`;
  }, 1_800_000);

  it('runs every restore step', () => {
    expect(restoreState, restoreState).toMatch(/^succeeded/);
  });

  it('runs artisan about as www-data and reaches the restored database', async () => {
    const about = await box.sh(
      'cd /var/www/sekela/current && sudo -u www-data php8.3 artisan about',
    );
    expect(about.exitCode).toBe(0);
    expect(about.output).toContain('Debug Mode ........................................... OFF');
    const status = await box.sh(
      'cd /var/www/sekela/current && sudo -u www-data php8.3 artisan migrate:status',
    );
    expect(status.exitCode).toBe(0);
    const users = await box.sh("mariadb -uroot -N -e 'SELECT COUNT(*) FROM sekela.users'");
    expect(users.output.trim()).toBe('2');
  });

  it('answers the homepage over HTTPS via --resolve', async () => {
    const res = await box.sh(
      'curl -sk --resolve testapi.sekela.app:443:127.0.0.1 https://testapi.sekela.app/',
    );
    expect(res.output).toContain('sekela ok');
    expect(res.output).toContain('release=1');
    expect(res.output).toContain('user=www-data');
  });

  it('makes storage writable by deploy and www-data', async () => {
    for (const u of ['deploy', 'www-data']) {
      const r = await box.sh(
        `sudo -u ${u} bash -c 'touch /var/www/sekela/storage/app/.w-${u} && rm /var/www/sekela/storage/app/.w-${u}'`,
      );
      expect(r.exitCode, u).toBe(0);
    }
  });

  it('passes the four deploy-hook prerequisites', async () => {
    expect((await box.sh('command -v setfacl')).exitCode).toBe(0);
    expect((await box.sh('id -nG deploy')).output.split(/\s+/)).toContain('www-data');
    expect((await box.sh('id -G www-data | wc -w')).output.trim()).toBe('1');
    const perm = await box.sh(
      `cd /var/www/sekela/current && sudo -u www-data php8.3 artisan tinker --execute "echo decoct(config('filesystems.disks.local.permissions.dir.public'))"`,
    );
    expect(perm.output.trim()).toBe('775');
  });

  it('keeps the layout the deploy script expects', async () => {
    const out = (
      await box.sh(
        'cd /var/www/sekela && readlink current; readlink releases/1/.env; readlink releases/1/storage; stat -c "%a %U:%G" .env; test -e deployment-currently-running && echo LOCK || echo nolock; ls releases/1/public/uploads | sort | head -3',
      )
    ).output;
    expect(out).toContain('releases/1');
    expect(out).toContain('../../.env');
    expect(out).toContain('../../storage');
    expect(out).toContain('640 deploy:www-data');
    expect(out).toContain('nolock');
    expect(out).toContain('avatars');
  });

  it('writes the .env on the new server per G.7 without leaking values', async () => {
    const env = (await box.sh('cat /var/www/sekela/.env')).output;
    expect(env).toMatch(/^APP_DEBUG=false$/m);
    expect(env).toMatch(/^DB_USERNAME=sekela_app$/m);
    expect(env).toMatch(/^DB_DATABASE=sekela$/m);
    expect(env.match(/^SESSION_DRIVER=/gm)).toHaveLength(1);
    expect(env).toMatch(/^SESSION_DRIVER=database$/m);
    expect(env).not.toContain('fixture-db-password-9f8e7d');
    const steps = JSON.stringify(await h.t.db.select().from(runSteps));
    expect(steps).not.toContain('fixture-db-password-9f8e7d');
    expect(steps).toContain('DB_PASSWORD set to the new app user password');
  });
});

// ------------------------------------------------------------------ Phase 7: test deploys

const fixtures = join(import.meta.dirname, '../../../tests/fixtures');
const REPO = 'Support-Education/sekela_backend';

/** The repository's files with the kit's pipeline change set applied (what CI would check out). */
function patchedDeploymentFiles(): Record<string, string> {
  const dep = join(fixtures, 'sekela-deployment/.github/deployment');
  const files: Record<string, string> = {};
  for (const f of [
    'deploy.sh',
    'prepare.sh',
    'hooks/after-activation.sh',
    'hooks/before-activation.sh',
    'hooks/flush-opcache.sh',
    'hooks/set-file-permissions.sh',
  ]) {
    files[`.github/deployment/${f}`] = readFileSync(join(dep, f), 'utf8');
  }
  files['.github/workflows/staging.yml'] = readFileSync(
    join(fixtures, 'sekela-deployment/.github/workflows/staging.yml'),
    'utf8',
  );
  const [pipeline] = generateKit(files, {
    deployWorkflow: '.github/workflows/staging.yml',
    deployJob: 'deploy-staging',
    variablePrefix: 'STAGING',
    current: {
      host: '35.158.230.232',
      sshUser: 'bitnami',
      baseDirectory: '/opt/bitnami/nginx/html/',
      phpExecutable: 'php',
    },
    rehearsal: { baseDirectory: '/var/www/sekela', sshUser: 'deploy', phpExecutable: 'php8.3' },
    targetPhp: '8.3',
  });
  for (const f of pipeline!.files) files[f.path] = f.after;
  return files;
}

/** Builds artifacts.tar.gz exactly like the workflow's build job: the app plus .github/deployment. */
function buildArtifacts(deployment: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'tulia-ci-'));
  cpSync(join(fixtures, 'laravel-app'), dir, { recursive: true });
  for (const [path, content] of Object.entries(deployment)) {
    if (!path.startsWith('.github/deployment/')) continue;
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const out = join(mkdtempSync(join(tmpdir(), 'tulia-art-')), 'artifacts.tar.gz');
  execFileSync('bash', [
    '-c',
    `cd "${dir}" && tar --create --gzip --exclude=storage --file "${out}" * .github/deployment`,
  ]);
  return out;
}

/**
 * Runs the real prepare.sh on a "CI runner" (the old-server container, which has bash, ssh and scp),
 * which uploads the artifacts to the new server and runs the real deploy.sh and hooks there.
 */
async function ciDeploy(
  artifacts: string,
  base: string,
  key: string,
): Promise<{ code: number; output: string }> {
  const run = async () => {
    const ip = box.container.getIpAddress('bridge');
    const [target] = await h.t.db.select().from(servers).where(eq(servers.id, h.serverIds.target!));
    const knownHosts = `${ip} ${target!.hostKey}`;
    await source.container.copyFilesToContainer([
      { source: artifacts, target: '/runner/artifacts.tar.gz' },
    ]);
    await source.container.copyContentToContainer([
      { content: key, target: '/runner/key', mode: 0o600 },
      { content: knownHosts, target: '/runner/known_hosts', mode: 0o644 },
    ]);
    return source.sh(
      `cd /runner && tar -xf artifacts.tar.gz .github/deployment/prepare.sh -O | bash -se -- "${base}" deploy "${ip}" 22 "$(cat key)" "$(cat known_hosts)" php8.3 2>&1`,
    );
  };
  const r = await run();
  return { code: r.exitCode, output: r.output };
}

describe('test deploys with the real deploy scripts (Phase 7 acceptance)', () => {
  let artifacts = '';
  let deployKey = '';

  beforeAll(async () => {
    artifacts = buildArtifacts(patchedDeploymentFiles());
    h.github.addRepo(REPO, ['staging.yml', 'deploy-rehearsal.yml']);
    const r = await h.run('Point CI at the test deploy target', [
      {
        stepKey: 'ci',
        operationId: 'SET_CI_TARGET',
        serverId: null,
        role: 'target',
        input: {
          purpose: 'rehearsal',
          repo: REPO,
          deployUser: 'deploy',
          baseDirectory: '/var/www/sekela',
          phpExecutable: 'php8.3',
        },
      },
    ]);
    const [ciStep] = await h.t.db.select().from(runSteps).where(eq(runSteps.runId, r.id));
    expect(r.state, ciStep?.error ?? '').toBe('succeeded');
    deployKey = h.github.repos.get(REPO)!.secrets.get('DEPLOY_SSH_KEY')!;
    // The fake GitHub runs the test deploy workflow's deploy job for real.
    h.github.onDispatch = async () => {
      const res = await ciDeploy(artifacts, '/var/www/sekela', deployKey);
      return res.code === 0 ? 'success' : 'failure';
    };
  }, 600_000);

  const rehearse = (attempt: number) =>
    h.run(`Test deploy ${attempt}`, [
      {
        stepKey: `rehearsal_${attempt}`,
        operationId: 'DISPATCH_REHEARSAL',
        serverId: null,
        role: 'target',
        input: {
          repo: REPO,
          attempt,
          baseDirectory: '/var/www/sekela',
          keepReleases: 5,
          deployUser: 'deploy',
          webUser: 'www-data',
          database: 'sekela',
          phpExecutable: 'php8.3',
          timeoutMinutes: 10,
        },
      },
    ]);

  it('passes the first test deploy on the previous-release path (uploads carried over)', async () => {
    const r = await rehearse(1);
    const [step] = await h.t.db.select().from(runSteps).where(eq(runSteps.runId, r.id));
    expect(r.state, `${step?.error}\n${step?.output.slice(-3000)}`).toBe('succeeded');
    expect((await box.sh('readlink /var/www/sekela/current')).output.trim()).toBe('releases/2');
    expect((await box.sh('ls /var/www/sekela/releases/2/public/uploads')).output).toContain(
      'avatars',
    );
    expect(step!.output).toContain('PHP-FPM was reloaded');
  });

  it('keeps go-live locked after one test deploy', async () => {
    const passed = await h.t.db.select().from(rehearsals);
    expect(passed.filter((x) => x.status === 'passed')).toHaveLength(1);
  });

  it('passes the second test deploy', async () => {
    const r = await rehearse(2);
    const [step] = await h.t.db.select().from(runSteps).where(eq(runSteps.runId, r.id));
    expect(r.state, `${step?.error}\n${step?.output.slice(-3000)}`).toBe('succeeded');
    expect((await box.sh('readlink /var/www/sekela/current')).output.trim()).toBe('releases/3');
    const passed = await h.t.db.select().from(rehearsals);
    expect(passed.filter((x) => x.status === 'passed')).toHaveLength(2);
    // The test deploy ran migrations against the new server's own (restored) database.
    expect(
      Number(
        (
          await box.sh("mariadb -uroot -N -e 'SELECT COUNT(*) FROM sekela.tulia_fake_migrations'")
        ).output.trim(),
      ),
    ).toBeGreaterThanOrEqual(2);
  });

  it('compares the old and new servers without reading .env values', async () => {
    const r = await h.run('Compare servers', [
      {
        stepKey: 'compare_servers',
        operationId: 'COMPARE_SERVERS',
        serverId: null,
        role: 'target',
        input: {
          domain: 'testapi.sekela.app',
          baseDirectory: '/var/www/sekela',
          sourceBaseDirectory: '/opt/bitnami/nginx/html',
          database: 'sekela',
          sourceDatabase: 'sekela',
          delaySeconds: 0,
        },
      },
    ]);
    const [step] = await h.t.db.select().from(runSteps).where(eq(runSteps.runId, r.id));
    expect(r.state, `${step?.error}\n${step?.output.slice(-3000)}`).toBe('succeeded');
    const [m] = await h.t.db.select().from(migrations).where(eq(migrations.id, h.migrationId));
    const report = m!.draft.serverComparison as {
      checked: { paths: number; tables: number; envKeys: number };
      differences: { kind: string; item: string; blocking: boolean }[];
    };
    expect(report.checked.paths).toBeGreaterThan(0);
    expect(report.checked.tables).toBeGreaterThan(0);
    expect(report.checked.envKeys).toBeGreaterThan(0);
    // The test deploys ran the app's migrations on the new server only.
    expect(report.differences).toContainEqual(
      expect.objectContaining({ kind: 'database', item: 'tulia_fake_migrations', blocking: true }),
    );
    // Key names only: no value from either .env reaches the step log or the report.
    const env = (await box.sh('cat /var/www/sekela/.env')).output;
    const values = env
      .split('\n')
      .filter((l) => /^(APP_KEY|DB_PASSWORD|[A-Z_]*SECRET[A-Z_]*)=/.test(l))
      .map((l) => l.split('=').slice(1).join('=').replace(/^"|"$/g, ''))
      .filter((v) => v.length >= 8);
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) {
      expect(step!.output).not.toContain(v);
      expect(JSON.stringify(report)).not.toContain(v);
    }
  }, 600_000);

  it('works on the first-deploy path with the kit, where the original deploy.sh aborts', async () => {
    await box.sh(
      'install -d -m 2775 -o deploy -g www-data /var/www/firstdeploy && install -m 640 -o deploy -g www-data /var/www/sekela/.env /var/www/firstdeploy/.env',
    );
    const res = await ciDeploy(artifacts, '/var/www/firstdeploy', deployKey);
    expect(res.code, res.output.slice(-3000)).toBe(0);
    expect((await box.sh('readlink /var/www/firstdeploy/current')).output.trim()).toBe(
      'releases/1',
    );

    const original = buildArtifacts(
      Object.fromEntries(
        [
          'deploy.sh',
          'prepare.sh',
          'hooks/after-activation.sh',
          'hooks/before-activation.sh',
          'hooks/flush-opcache.sh',
          'hooks/set-file-permissions.sh',
        ].map((f) => [
          `.github/deployment/${f}`,
          readFileSync(join(fixtures, 'sekela-deployment/.github/deployment', f), 'utf8'),
        ]),
      ),
    );
    await box.sh(
      'install -d -m 2775 -o deploy -g www-data /var/www/firstdeploy2 && install -m 640 -o deploy -g www-data /var/www/sekela/.env /var/www/firstdeploy2/.env',
    );
    const before = await ciDeploy(original, '/var/www/firstdeploy2', deployKey);
    expect(before.code).not.toBe(0);
    expect(before.output).toMatch(/cannot stat '\/public\/uploads'/);
  });
});

describe('go-live and rollback (Phase 8 acceptance)', () => {
  const srcBase = '/opt/bitnami/nginx/html';
  const srcEnv = `${srcBase}/.env`;
  const base = '/var/www/sekela';
  const domain = 'testapi.sekela.app';
  const ip = '35.158.230.232';
  const ci = {
    repo: REPO,
    variablePrefix: 'STAGING',
    knownHostsSecret: 'TEST_SSH_KNOWN_HOSTS',
    sshKeySecret: 'TEST_SSH_KEY',
  };
  const stepsOf = (
    list: [string, string, 'source' | 'target' | 'none', Record<string, unknown>][],
  ) =>
    list.map(([stepKey, operationId, role, input]) => ({
      stepKey,
      operationId,
      role,
      serverId: null,
      input,
    }));
  const describeRun = async (id: string, state: string) => {
    const rows = await h.t.db
      .select()
      .from(runSteps)
      .where(eq(runSteps.runId, id))
      .orderBy(asc(runSteps.position));
    return `${state}: ${rows.map((s) => `${s.stepKey}=${s.status}${s.error ? ` (${s.error})` : ''}`).join(', ')}`;
  };
  const schedulerActive = async (c: SshContainer, user: string) =>
    Number(
      (
        await c.sh(
          `crontab -u ${user} -l 2>/dev/null | grep schedule:run | grep -vc '^[[:space:]]*#' || true`,
        )
      ).output.trim(),
    );
  const down = async (c: SshContainer, dir: string) =>
    (
      await c.sh(
        `test -f "$(readlink -f ${dir}/current/storage)/framework/down" && echo yes || echo no`,
      )
    ).output.trim() === 'yes';
  const migrationDraft = async () => {
    const { migrations } = await import('@tulia/db');
    return (await h.t.db.select().from(migrations))[0]!.draft as {
      rollbackWrites: { newWrites: boolean | null; changedTables: string[] };
    };
  };
  let cutover = '';
  let monitor = '';

  beforeAll(async () => {
    // Lightsail: both instances, with the static IP on the old server (fake API, real servers).
    const inst = (name: string, publicIp: string, staticIpName: string | null) => ({
      name,
      region: 'eu-central-1',
      availabilityZone: 'eu-central-1a',
      blueprintId: 'nginx',
      bundleId: 'small_3_0',
      publicIp,
      privateIp: null,
      state: 'running' as const,
      staticIpName,
      username: 'ubuntu',
      ramGb: 2,
      cpuCount: 2,
      diskGb: 60,
      tags: {},
      openPorts: [22, 80, 443],
    });
    h.lightsail.seed(
      [
        inst('sekela-staging-bitnami', ip, 'sekela-staging-ip'),
        inst('sekela-staging', '3.120.0.9', null),
      ],
      [{ name: 'sekela-staging-ip', ipAddress: ip, attachedTo: 'sekela-staging-bitnami' }],
    );
    await h.t.db
      .update(servers)
      .set({ instanceName: 'sekela-staging-bitnami', region: 'eu-central-1', publicIp: ip })
      .where(eq(servers.name, 'source'));
    await h.t.db
      .update(servers)
      .set({ instanceName: 'sekela-staging', region: 'eu-central-1', publicIp: '3.120.0.9' })
      .where(eq(servers.name, 'target'));
    // Writes on the old server after the first copy: a new upload and a new table.
    await source.sh(
      `install -m 664 -o bitnami -g daemon /dev/null ${srcBase}/current/public/uploads/after-restore.txt && echo late > ${srcBase}/current/public/uploads/after-restore.txt`,
    );
    await source.sh(
      `mariadb -uroot -e "CREATE TABLE sekela.tulia_cutover_marker (id INT PRIMARY KEY); INSERT INTO sekela.tulia_cutover_marker VALUES (1)"`,
    );
    await h.approveIndividually(['cutover', 'cutover.restore_database', 'rollback']);

    const r = await h.run(
      'Cut over',
      stepsOf([
        ['cutover.freeze', 'FREEZE_DEPLOYS', 'none', { repo: REPO }],
        ['cutover.maintenance_on_source', 'MAINTENANCE_ON', 'source', { baseDirectory: srcBase }],
        ['cutover.disable_scheduler_source', 'DISABLE_SCHEDULER', 'source', { user: 'bitnami' }],
        [
          'cutover.backup_database',
          'BACKUP_DATABASE',
          'source',
          { database: 'sekela', envFile: srcEnv },
        ],
        [
          'cutover.count_rows_source',
          'CHECK_ROW_COUNTS',
          'source',
          { database: 'sekela', envFile: srcEnv, mode: 'record' },
        ],
        ['cutover.verify_backup', 'VERIFY_BACKUP', 'source', { envFile: srcEnv }],
        ['cutover.transfer', 'TRANSFER_ARTIFACT', 'target', { kinds: ['database'] }],
        ['cutover.restore_database', 'RESTORE_DATABASE', 'target', { database: 'sekela' }],
        [
          'cutover.compare_rows',
          'CHECK_ROW_COUNTS',
          'target',
          { database: 'sekela', envFile: `${base}/.env`, mode: 'compare' },
        ],
        [
          'cutover.final_sync',
          'FINAL_SYNC',
          'target',
          { baseDirectory: base, sourceBaseDirectory: srcBase, owner: 'deploy', group: 'www-data' },
        ],
        ['cutover.install_tls', 'INSTALL_TLS', 'target', { domain, mode: 'transfer' }],
        [
          'cutover.record_writes',
          'CHECK_NEW_WRITES',
          'target',
          { database: 'sekela', baseDirectory: base, mode: 'record' },
        ],
        ['cutover.enable_scheduler_target', 'ENABLE_SCHEDULER', 'target', { user: 'deploy' }],
        [
          'cutover.maintenance_off_target',
          'MAINTENANCE_OFF',
          'target',
          { baseDirectory: base, phpExecutable: 'php8.3' },
        ],
        [
          'cutover.health_check_target',
          'HEALTH_CHECK',
          'target',
          {
            domain,
            phpExecutable: 'php8.3',
            baseDirectory: base,
            webUser: 'www-data',
            deployUser: 'deploy',
          },
        ],
        [
          'cutover.move_static_ip',
          'MOVE_STATIC_IP',
          'none',
          { staticIpName: 'sekela-staging-ip', staticIp: ip, to: 'target' },
        ],
        [
          'cutover.set_ci_target',
          'SET_CI_TARGET',
          'target',
          {
            purpose: 'production',
            ...ci,
            deployUser: 'deploy',
            baseDirectory: base,
            phpExecutable: 'php8.3',
          },
        ],
        ['cutover.unfreeze', 'UNFREEZE_DEPLOYS', 'none', { repo: REPO }],
      ]),
    );
    cutover = await describeRun(r.id, r.state);
    const mon = await h.run(
      'Monitor',
      stepsOf([
        [
          'monitor.health_check',
          'HEALTH_CHECK',
          'target',
          {
            domain,
            phpExecutable: 'php8.3',
            baseDirectory: base,
            webUser: 'www-data',
            deployUser: 'deploy',
            scope: 'monitor',
          },
        ],
      ]),
    );
    monitor = await describeRun(mon.id, mon.state);
  }, 1_800_000);

  it('runs every go-live step', () => {
    expect(cutover, cutover).toMatch(/^succeeded/);
  });

  it('enables the scheduler only on the new server and leaves the old server in maintenance', async () => {
    expect(await schedulerActive(box, 'deploy')).toBe(1);
    expect(await schedulerActive(source, 'bitnami')).toBe(0);
    expect(await down(source, srcBase)).toBe(true);
    expect(await down(box, base)).toBe(false);
  });

  it('moves the static IP and points CI at the new server', async () => {
    expect((await h.lightsail.getStaticIp('eu-central-1', 'sekela-staging-ip'))!.attachedTo).toBe(
      'sekela-staging',
    );
    const [t] = await h.t.db.select().from(servers).where(eq(servers.name, 'target'));
    expect(t!.publicIp).toBe(ip);
    expect(t!.host).toBe(box.host);
    expect(h.github.repos.get(REPO)!.variables.get('STAGING_HOST')).toBe(ip);
    expect(h.github.repos.get(REPO)!.variables.get('DEPLOY_FROZEN')).toBe('false');
  });

  it('carries the final database and the late upload over', async () => {
    expect(
      (
        await box.sh("mariadb -uroot -N -e 'SELECT COUNT(*) FROM sekela.tulia_cutover_marker'")
      ).output.trim(),
    ).toBe('1');
    const f = await box.sh(`stat -c '%U:%G %a' ${base}/current/public/uploads/after-restore.txt`);
    expect(f.output.trim()).toBe('deploy:www-data 664');
  });

  it("serves the old server's certificate", async () => {
    const served = await box.sh(
      `echo | openssl s_client -connect 127.0.0.1:443 -servername ${domain} 2>/dev/null | openssl x509 -noout -fingerprint -sha256`,
    );
    const original = await source.sh(
      `openssl x509 -in /opt/bitnami/letsencrypt/certificates/${domain}.crt -noout -fingerprint -sha256`,
    );
    const hex = (s: string) => s.trim().split('=')[1]?.toLowerCase();
    expect(hex(served.output)).toBeTruthy();
    expect(hex(served.output)).toBe(hex(original.output));
    expect((await box.sh(`stat -c '%a' /etc/nginx/ssl/${domain}/privkey.pem`)).output.trim()).toBe(
      '600',
    );
  });

  it('passes the post-cutover monitoring checks', () => {
    expect(monitor, monitor).toMatch(/^succeeded/);
  });

  it('refuses to enable the scheduler on the old server while the new server runs it', async () => {
    await h.approveIndividually(['cutover']);
    const r = await h.run(
      'Wrong order',
      stepsOf([
        ['cutover.enable_scheduler_source', 'ENABLE_SCHEDULER', 'source', { user: 'bitnami' }],
      ]),
    );
    expect(r.state).toBe('failed');
    expect(await describeRun(r.id, r.state)).toMatch(/never run on both servers/);
    expect(await schedulerActive(source, 'bitnami')).toBe(0);
  });

  it('rolls back: IP, scheduler and CI on the old server again, new writes reported', async () => {
    // The app writes on the new server after go-live.
    await box.sh(`mariadb -uroot -e "INSERT INTO sekela.tulia_cutover_marker VALUES (2)"`);
    const r = await h.run(
      'Roll back',
      stepsOf([
        ['rollback.freeze', 'FREEZE_DEPLOYS', 'none', { repo: REPO }],
        [
          'rollback.maintenance_on_target',
          'MAINTENANCE_ON',
          'target',
          { baseDirectory: base, phpExecutable: 'php8.3' },
        ],
        ['rollback.disable_scheduler_target', 'DISABLE_SCHEDULER', 'target', { user: 'deploy' }],
        [
          'rollback.check_new_writes',
          'CHECK_NEW_WRITES',
          'target',
          { database: 'sekela', baseDirectory: base, mode: 'compare' },
        ],
        [
          'rollback.move_static_ip',
          'MOVE_STATIC_IP',
          'none',
          { staticIpName: 'sekela-staging-ip', staticIp: ip, to: 'source' },
        ],
        ['rollback.enable_scheduler_source', 'ENABLE_SCHEDULER', 'source', { user: 'bitnami' }],
        [
          'rollback.maintenance_off_source',
          'MAINTENANCE_OFF',
          'source',
          { baseDirectory: srcBase },
        ],
        [
          'rollback.set_ci_target',
          'SET_CI_TARGET',
          'source',
          {
            purpose: 'rollback',
            ...ci,
            deployUser: 'bitnami',
            baseDirectory: srcBase,
            phpExecutable: 'php',
          },
        ],
        ['rollback.unfreeze', 'UNFREEZE_DEPLOYS', 'none', { repo: REPO }],
        [
          'rollback.verify',
          'HEALTH_CHECK',
          'source',
          {
            domain,
            phpExecutable: '/opt/bitnami/php/bin/php',
            baseDirectory: srcBase,
            webUser: 'daemon',
            deployUser: 'bitnami',
            scope: 'site',
          },
        ],
      ]),
    );
    const state = await describeRun(r.id, r.state);
    expect(state, state).toMatch(/^succeeded/);
    expect(await schedulerActive(source, 'bitnami')).toBe(1);
    expect(await schedulerActive(box, 'deploy')).toBe(0);
    expect(await down(source, srcBase)).toBe(false);
    expect(await down(box, base)).toBe(true);
    expect((await h.lightsail.getStaticIp('eu-central-1', 'sekela-staging-ip'))!.attachedTo).toBe(
      'sekela-staging-bitnami',
    );
    const draft = await migrationDraft();
    expect(draft.rollbackWrites.newWrites).toBe(true);
    expect(draft.rollbackWrites.changedTables).toEqual(['tulia_cutover_marker']);
  });
});

describe('optional IPsec module (Phase 9.2, G.8)', () => {
  const psk = 'fixture-ipsec-psk-0123456789abcdef';
  const tunnel = {
    name: 'cbe',
    peer: '197.156.127.97',
    identity: '35.158.230.232',
    innerAddress: '192.168.60.2/32',
    remoteHosts: ['172.30.113.10', '172.30.113.11'],
    pskSecret: 'ipsec-cbe-psk',
    hostMappings: [{ host: 'api.cbebirr.com', ip: '172.30.113.10' }],
    enabled: false,
  };
  const step = (stepKey: string, operationId: string, input: Record<string, unknown>) => ({
    stepKey,
    operationId,
    input,
    serverId: null,
    role: 'target' as const,
  });
  const snat = async () =>
    (await box.sh("iptables -t nat -S POSTROUTING | grep -c 'tulia-cbe' || true")).output.trim();
  let configured = '';
  let outputs = '';

  beforeAll(async () => {
    await h.t.db.insert(secrets).values({
      workspaceId: h.workspaceId,
      name: 'ipsec-cbe-psk',
      valueEnc: await h.vault.encrypt(psk),
    });
    // Twice: the second run must change nothing and add no duplicate rules.
    const r = await h.run('IPsec', [
      step('ipsec_1', 'CONFIGURE_IPSEC', tunnel),
      step('ipsec_2', 'CONFIGURE_IPSEC', tunnel),
      step('ipsec_check', 'CHECK_IPSEC', tunnel),
    ]);
    const rows = await h.t.db
      .select()
      .from(runSteps)
      .where(eq(runSteps.runId, r.id))
      .orderBy(asc(runSteps.position));
    configured = `${r.state}: ${rows.map((s) => `${s.stepKey}=${s.status}${s.error ? ` (${s.error})` : ''}`).join(', ')}`;
    outputs = rows.map((s) => s.output).join('\n');
  }, 900_000);

  it('configures the tunnel idempotently', () => {
    expect(configured, configured).toMatch(/^succeeded/);
  });

  it('writes the connection and keeps the PSK in a 600 file only', async () => {
    const conf = (await box.sh('cat /etc/ipsec.conf')).output;
    expect(conf).toContain('conn tulia-cbe');
    expect(conf).toContain('rightsubnet=172.30.113.10/32,172.30.113.11/32');
    expect(conf).toContain('auto=add');
    expect(conf.match(/# BEGIN tulia cbe/g)).toHaveLength(1);
    expect((await box.sh('stat -c %a /etc/ipsec.secrets')).output.trim()).toBe('600');
    expect((await box.sh('cat /etc/ipsec.secrets')).output).toContain(psk);
    expect(outputs).not.toContain(psk);
  });

  it('adds one SNAT rule per remote host, a managed hosts block and a peer-only firewall rule', async () => {
    expect(await snat()).toBe('2');
    expect((await box.sh('getent hosts api.cbebirr.com')).output).toContain('172.30.113.10');
    expect(h.lightsail.state.peerRules.get('sekela-staging')).toEqual([
      { protocol: 'udp', port: 500, cidr: '197.156.127.97/32' },
      { protocol: 'udp', port: 4500, cidr: '197.156.127.97/32' },
    ]);
  });

  it('reports a disabled tunnel as down without failing', () => {
    expect(outputs, outputs.slice(-1500)).toContain('tulia-cbe is not established');
    expect(outputs, outputs.slice(-1500)).toContain('api.cbebirr.com resolves to 172.30.113.10');
  });

  it('removes everything on disable', async () => {
    const r = await h.run('IPsec off', [
      step('ipsec_off', 'DISABLE_IPSEC', { name: 'cbe', peer: tunnel.peer }),
    ]);
    expect(r.state).toBe('succeeded');
    expect(await snat()).toBe('0');
    expect(
      (await box.sh('grep -c tulia /etc/ipsec.conf /etc/ipsec.secrets /etc/hosts || true')).output,
    ).not.toMatch(/:[1-9]/);
    expect(h.lightsail.state.peerRules.get('sekela-staging')).toEqual([]);
  });
});
