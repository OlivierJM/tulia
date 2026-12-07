import { describe, expect, it } from 'vitest';
import { profileTemplate, validateProfile } from './profiles';

describe('server profiles', () => {
  const sekela = profileTemplate('sekela-staging') as Record<string, unknown>;

  it('accepts the Sekela staging profile', () => {
    const r = validateProfile(sekela);
    expect(r.ok).toBe(true);
  });

  it('accepts the Sekela production profile, which deploys from main through production.yml', () => {
    const r = validateProfile(profileTemplate('sekela-production'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.instance.staticIpName).toBe('prod-static-ip');
    expect(r.spec.ci?.hostVariable).toBe('PRODUCTION_HOST');
    expect(r.spec.ci?.branch).toBeUndefined();
  });

  it.each([
    ['trailing slash', { layout: { baseDirectory: '/var/www/sekela/' } }, 'layout.baseDirectory'],
    [
      'ends in /current',
      { layout: { baseDirectory: '/var/www/sekela/current' } },
      'layout.baseDirectory',
    ],
    [
      'PHP 8.2',
      { runtime: { phpVersion: '8.2', phpExecutable: 'php8.2', fpmService: 'php8.2-fpm' } },
      'runtime.phpVersion',
    ],
    ['root DB user', { database: { appUser: 'root' } }, 'database.appUser'],
    ['arbitrary sudo', { sudoAllowlist: ['/bin/bash'] }, 'sudoAllowlist.0'],
  ])('rejects %s', (_label, patch, path) => {
    const merged = structuredClone(sekela) as Record<string, Record<string, unknown>>;
    for (const [k, v] of Object.entries(patch))
      merged[k] = Array.isArray(v) ? (v as never) : { ...(merged[k] ?? {}), ...(v as object) };
    const r = validateProfile(merged);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.path)).toContain(path);
  });
});
