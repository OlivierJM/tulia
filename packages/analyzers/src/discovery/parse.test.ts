import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDiscoveryReport } from './parse';

const dir = join(import.meta.dirname, '../../../../tests/fixtures/discovery');
const report = ['server', 'runtime', 'app', 'pipeline']
  .map((s) => readFileSync(join(dir, `bitnami-source-${s}.txt`), 'utf8'))
  .join('\n');

describe('parseDiscoveryReport (Bitnami source fixture)', () => {
  const d = parseDiscoveryReport(report);

  it('reads the system', () => {
    expect(d.system.osId).toBe('debian');
    expect(d.system.osVersion).toBe('11');
    expect(d.system.isBitnami).toBe(true);
    expect(d.system.cpuCount).toBeGreaterThan(0);
  });

  it('reads PHP and FPM', () => {
    expect(d.php.version).toMatch(/^8\.1\.\d+$/);
    expect(d.php.modules).toEqual(expect.arrayContaining(['mbstring', 'pdo_mysql', 'zip']));
    expect(d.php.ini.memory_limit).toBe('-1');
    expect(d.php.fpm.user).toBe('daemon');
    expect(d.php.fpm.socket).toBe('/opt/bitnami/php/var/run/www.sock');
  });

  it('reads Nginx', () => {
    expect(d.web.server).toBe('nginx');
    expect(d.web.clientMaxBodySize).toBe('40M');
    expect(d.web.fastcgiReadTimeout).toBe('300');
    expect(d.web.fastcgiPass).toContain('unix:/opt/bitnami/php/var/run/www.sock');
  });

  it('finds the release layout', () => {
    expect(d.app.baseDirectory).toBe('/opt/bitnami/nginx/html');
    expect(d.app.layout).toBe('releases');
    expect(d.app.releaseNaming).toBe('numeric');
    expect(d.app.currentRelease).toBe('1113');
    expect(d.app.releases).toEqual(['894', '1109', '1110', '1111', '1112', '1113']);
    expect(d.app.envInBase).toBe(true);
    expect(d.app.storageInBase).toBe(true);
    expect(d.app.hasSharedDir).toBe(false);
    expect(d.app.owner).toBe('bitnami');
    expect(d.app.webUser).toBe('daemon');
    expect(d.app.strayFiles).toEqual(expect.arrayContaining(['.env.save1', 'temp-folder']));
  });

  it('reads .env keys without secret values and spots duplicates', () => {
    expect(d.app.duplicateEnvKeys).toEqual(
      expect.arrayContaining(['SESSION_DRIVER', 'SESSION_LIFETIME']),
    );
    expect(d.app.env.find((e) => e.key === 'APP_DEBUG')?.value).toBe('true');
    expect(d.app.env.find((e) => e.key === 'DB_PASSWORD')?.value).toBeUndefined();
    expect(d.app.env.find((e) => e.key === 'BACKUP_TEMP_PATH')?.referencesBitnami).toBe(true);
  });

  it('reads Laravel and Composer', () => {
    expect(d.app.laravelVersion).toBe('10.50.4');
    expect(d.app.composer.platformPhp).toBe('8.1.0');
    expect(d.app.composer.packages['lcobucci/jwt']).toBe('5.3.0');
    expect(d.app.composer.phpRequirements).toContainEqual({
      package: 'lcobucci/jwt',
      constraint: '~8.1.0 || ~8.2.0 || ~8.3.0',
    });
    expect(d.app.filesystemsDirPerms).toEqual({ local: '775', public: '775' });
    expect(d.app.schedule.length).toBe(3);
  });

  it('reads the deploy hooks byte-for-byte', () => {
    const names = d.pipeline.hooks.map((h) => h.name).sort();
    expect(names).toEqual([
      'after-activation.sh',
      'before-activation.sh',
      'deploy.sh',
      'flush-opcache.sh',
      'prepare.sh',
      'set-file-permissions.sh',
    ]);
    expect(d.pipeline.hooks.find((h) => h.name === 'deploy.sh')?.sha256Prefix).toBe(
      '64c313d4f92bd03d',
    );
  });

  it('reads the database and that the app connects as root', () => {
    expect(d.database.engine).toBe('mariadb');
    expect(d.database.database).toBe('sekela');
    expect(d.database.appTableCount).toBe(5);
    expect(d.database.tableCollations.utf8mb4_unicode_ci).toBe(5);
    expect(d.database.appUserIsRoot).toBe(true);
    expect(d.database.routines).toBe(0);
  });

  it('reads the scheduler cron', () => {
    expect(d.pipeline.crontabs.bitnami?.[0]).toContain('artisan schedule:run');
  });
});
