import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { generateKit, type KitOptions } from './index';

const root = join(import.meta.dirname, '../../../tests/fixtures');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const files = {
  '.github/deployment/hooks/flush-opcache.sh': read(
    'sekela-deployment/.github/deployment/hooks/flush-opcache.sh',
  ),
  '.github/deployment/deploy.sh': read('sekela-deployment/.github/deployment/deploy.sh'),
  '.github/workflows/staging.yml': read('sekela-deployment/.github/workflows/staging.yml'),
  'composer.json': read('laravel-app/composer.json'),
};
const options: KitOptions = {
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
};
const [pipeline, php] = generateKit(files, options);

describe('laravel-release kit', () => {
  it('applies every pipeline change without warnings', () => {
    expect(pipeline!.warnings).toEqual([]);
    expect(pipeline!.files.map((f) => f.path).sort()).toEqual([
      '.github/deployment/deploy.sh',
      '.github/deployment/hooks/flush-opcache.sh',
      '.github/workflows/deploy-rehearsal.yml',
      '.github/workflows/staging.yml',
    ]);
  });

  it('reloads FPM via sudo before the HTTP flush and uses $php_executable', () => {
    const f = pipeline!.files.find((x) => x.path.endsWith('flush-opcache.sh'))!.after;
    expect(f).toContain('sudo -n systemctl reload "$fpm_service"');
    expect(f).toContain('"$php_executable" -r');
    expect(f).not.toMatch(/^\s*php -r/m);
  });

  it('guards the uploads copy', () => {
    const f = pipeline!.files.find((x) => x.path.endsWith('deploy.sh'))!.after;
    expect(f).toContain(
      'if [[ -n "${previous_release_directory_path:-}" && -d "$previous_release_directory_path/public/uploads" ]]; then',
    );
  });

  it('moves server values to variables, freezes and serialises deploys', () => {
    const wf = parse(pipeline!.files.find((x) => x.path.endsWith('staging.yml'))!.after);
    const job = wf.jobs['deploy-staging'];
    expect(job.concurrency).toEqual({ group: 'deploy-staging', 'cancel-in-progress': false });
    expect(job.if).toContain("vars.DEPLOY_FROZEN != 'true'");
    const env = job.steps.find((s: { name: string }) => s.name === 'Deploy').env;
    expect(env.ssh_host).toBe('${{ vars.STAGING_HOST }}');
    expect(env.base_directory).toBe('${{ vars.STAGING_BASE_DIR }}');
    expect(env.private_ssh_key).toBe('${{ secrets.TEST_SSH_KEY }}');
    expect(pipeline!.variables).toEqual({
      STAGING_HOST: '35.158.230.232',
      STAGING_SSH_USER: 'bitnami',
      STAGING_BASE_DIR: '/opt/bitnami/nginx/html/',
      STAGING_PHP: 'php',
      DEPLOY_FROZEN: 'false',
    });
  });

  it('moves every workflow to the target PHP and warns about the ones it cannot', () => {
    const withMore = {
      ...files,
      '.github/workflows/build.yml':
        'name: Build PR\non: pull_request\njobs:\n  b:\n    steps:\n      - uses: shivammathur/setup-php@v2\n        with:\n          php-version: "8.1"\n',
      '.github/workflows/legacy.yml':
        'name: Legacy\njobs:\n  b:\n    steps:\n      - with:\n          php-version: "7.4"\n',
    };
    const [, p] = generateKit(withMore, options);
    const build = p!.files.find((f) => f.path === '.github/workflows/build.yml');
    expect(build?.after).toContain('php-version: "8.3"');
    expect(p!.warnings.join(' ')).toContain('.github/workflows/legacy.yml sets php-version 7.4');
  });

  it('runs the rehearsal workflow on pushes to a migration branch', () => {
    const [p] = generateKit(files, { ...options, branch: 'staging-migration' });
    const wf = parse(p!.files.find((x) => x.path.endsWith('deploy-rehearsal.yml'))!.after);
    expect(wf.on).toEqual({ workflow_dispatch: null, push: { branches: ['staging-migration'] } });
    // The normal deploy workflow keeps its own triggers.
    const staging = parse(p!.files.find((x) => x.path.endsWith('staging.yml'))!.after);
    expect(staging.on).toEqual(parse(files['.github/workflows/staging.yml']).on);
  });

  it('adds a rehearsal workflow that deploys to the new server', () => {
    const wf = parse(pipeline!.files.find((x) => x.path.endsWith('deploy-rehearsal.yml'))!.after);
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
    expect(Object.keys(wf.jobs)).toEqual(['build', 'deploy-rehearsal']);
    const env = wf.jobs['deploy-rehearsal'].steps.find(
      (s: { name: string }) => s.name === 'Deploy',
    ).env;
    expect(env).toMatchObject({
      base_directory: '/var/www/sekela',
      ssh_user: 'deploy',
      ssh_host: '${{ vars.REHEARSAL_HOST }}',
      php_executable: 'php8.3',
      private_ssh_key: '${{ secrets.DEPLOY_SSH_KEY }}',
      ssh_known_hosts: '${{ secrets.REHEARSAL_KNOWN_HOSTS }}',
    });
  });

  it('leaves a renamed rehearsal workflow alone', () => {
    const path = '.github/workflows/deploy-staging.yml';
    const rehearsal = pipeline!.files.find((x) => x.path.endsWith('deploy-rehearsal.yml'))!.after;
    const [p] = generateKit({ ...files, [path]: rehearsal }, options);
    expect(p!.files.some((f) => /deploy-(rehearsal|staging)\.yml$/.test(f.path))).toBe(false);
    expect(p!.body).toContain('deploy-staging.yml');
  });

  it("does not mistake a repository's own deploy-staging.yml for the rehearsal workflow", () => {
    const path = '.github/workflows/deploy-staging.yml';
    const [p] = generateKit({ ...files, [path]: 'name: Ours\n' }, options);
    expect(p!.files.some((f) => f.path === path)).toBe(false);
    expect(p!.files.some((f) => f.path.endsWith('deploy-rehearsal.yml'))).toBe(true);
  });

  it('keeps the PHP move in its own change set', () => {
    expect(php!.files.map((f) => f.path).sort()).toEqual([
      '.github/workflows/staging.yml',
      'composer.json',
    ]);
    expect(php!.files.find((f) => f.path === 'composer.json')!.after).toContain('"php": "8.3"');
    expect(pipeline!.patch).toContain('+++ b/.github/deployment/deploy.sh');
  });

  it('is idempotent on already patched files', () => {
    const patched = Object.fromEntries(pipeline!.files.map((f) => [f.path, f.after]));
    const again = generateKit({ ...files, ...patched }, options)[0]!;
    expect(again.warnings).toEqual([]);
    expect(
      again.files.filter((f) => !f.path.endsWith('.yml')).every((f) => f.before === f.after),
    ).toBe(true);
  });
});
