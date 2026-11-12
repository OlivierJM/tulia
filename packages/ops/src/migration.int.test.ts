import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rehearsals, runSteps, secrets, servers } from '@keelson/db';
import { generateKit } from '@keelson/kit-laravel-release';
import { serverProfileSpecSchema } from '@keelson/shared';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { profileTemplate } from './profiles';
import { type SshContainer, startSshContainer } from './testing';
import { type OpsHarness, startOpsHarness } from './testing-env';

/**
 * The Sekela migration against containers, in order: provision the target (Phase 5), restore onto it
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

describe('restore onto the target (Phase 6 acceptance)', () => {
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

  it('writes the target .env per G.7 without leaking values', async () => {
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

// ------------------------------------------------------------------ Phase 7: rehearsals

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
  const dir = mkdtempSync(join(tmpdir(), 'keelson-ci-'));
  cpSync(join(fixtures, 'laravel-app'), dir, { recursive: true });
  for (const [path, content] of Object.entries(deployment)) {
    if (!path.startsWith('.github/deployment/')) continue;
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const out = join(mkdtempSync(join(tmpdir(), 'keelson-art-')), 'artifacts.tar.gz');
  execFileSync('bash', [
    '-c',
    `cd "${dir}" && tar --create --gzip --exclude=storage --file "${out}" * .github/deployment`,
  ]);
  return out;
}

/**
 * Runs the real prepare.sh on a "CI runner" (the source container, which has bash, ssh and scp),
 * which uploads the artifacts to the target and runs the real deploy.sh and hooks there.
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

describe('rehearsals with the real deploy scripts (Phase 7 acceptance)', () => {
  let artifacts = '';
  let deployKey = '';

  beforeAll(async () => {
    artifacts = buildArtifacts(patchedDeploymentFiles());
    h.github.addRepo(REPO, ['staging.yml', 'deploy-rehearsal.yml']);
    const r = await h.run('Point CI at the rehearsal target', [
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
    // The fake GitHub runs the rehearsal workflow's deploy job for real.
    h.github.onDispatch = async () => {
      const res = await ciDeploy(artifacts, '/var/www/sekela', deployKey);
      return res.code === 0 ? 'success' : 'failure';
    };
  }, 600_000);

  const rehearse = (attempt: number) =>
    h.run(`Rehearsal ${attempt}`, [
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

  it('passes the first rehearsal on the previous-release path (uploads carried over)', async () => {
    const r = await rehearse(1);
    const [step] = await h.t.db.select().from(runSteps).where(eq(runSteps.runId, r.id));
    expect(r.state, `${step?.error}\n${step?.output.slice(-3000)}`).toBe('succeeded');
    expect((await box.sh('readlink /var/www/sekela/current')).output.trim()).toBe('releases/2');
    expect((await box.sh('ls /var/www/sekela/releases/2/public/uploads')).output).toContain(
      'avatars',
    );
    expect(step!.output).toContain('PHP-FPM was reloaded');
  });

  it('keeps cutover locked after one rehearsal', async () => {
    const passed = await h.t.db.select().from(rehearsals);
    expect(passed.filter((x) => x.status === 'passed')).toHaveLength(1);
  });

  it('passes the second rehearsal', async () => {
    const r = await rehearse(2);
    const [step] = await h.t.db.select().from(runSteps).where(eq(runSteps.runId, r.id));
    expect(r.state, `${step?.error}\n${step?.output.slice(-3000)}`).toBe('succeeded');
    expect((await box.sh('readlink /var/www/sekela/current')).output.trim()).toBe('releases/3');
    const passed = await h.t.db.select().from(rehearsals);
    expect(passed.filter((x) => x.status === 'passed')).toHaveLength(2);
    // The rehearsal ran migrations against the target's own (restored) database.
    expect(
      Number(
        (
          await box.sh("mariadb -uroot -N -e 'SELECT COUNT(*) FROM sekela.keelson_fake_migrations'")
        ).output.trim(),
      ),
    ).toBeGreaterThanOrEqual(2);
  });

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
