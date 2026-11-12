import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readComposerFiles } from './composer';
import {
  chooseTargetPhp,
  evaluatePhpVersion,
  loadPhpPolicy,
  missingExtensions,
} from './php-policy';

const root = join(import.meta.dirname, '../../..');
const policy = loadPhpPolicy(readFileSync(join(root, 'policies/php.yaml'), 'utf8'));

describe('PHP security policy (Phase 3 acceptance)', () => {
  it.each(['8.1.18', '8.2.35', '8.3.35', '8.4.26', '8.3.0', '8.4.0RC2', '7.4.33', 'garbage', null])(
    'rejects %s',
    (v) => {
      expect(evaluatePhpVersion(v, policy).compliant).toBe(false);
    },
  );

  it.each(['8.3.36', '8.4.27', '8.5.12', '8.4.28'])('accepts %s', (v) => {
    expect(evaluatePhpVersion(v, policy).compliant).toBe(true);
  });

  it('explains why, with the CVEs', () => {
    const v = evaluatePhpVersion('8.3.35', policy);
    expect(v.status).toBe('below_floor');
    expect(v.reason).toContain('8.3.36');
    expect(v.advisories).toEqual(['CVE-2026-109618', 'CVE-2026-109619']);
    expect(evaluatePhpVersion('8.1.18', policy).status).toBe('end_of_life');
    expect(evaluatePhpVersion(null, policy).reason).toMatch(/treated as below/);
  });
});

describe('target choice for Sekela', () => {
  const facts = readComposerFiles(
    readFileSync(join(root, 'tests/fixtures/laravel-app/composer.json'), 'utf8'),
    readFileSync(join(root, 'tests/fixtures/laravel-app/composer.lock'), 'utf8'),
  );

  it('targets 8.3 with the reason', () => {
    const c = chooseTargetPhp(facts, policy);
    expect(c.branch).toBe('8.3');
    expect(c.reasons.join(' ')).toContain('lcobucci/jwt requires ~8.1.0 || ~8.2.0 || ~8.3.0');
    expect(c.reasons.join(' ')).toContain('laravel/framework 10 supports PHP 8.1 to 8.3');
    expect(c.reasons.join(' ')).toContain('config.platform.php is 8.1.0');
  });

  it('checks required extensions against the profile', () => {
    const profile = [
      'fpm',
      'cli',
      'mysql',
      'mbstring',
      'xml',
      'curl',
      'gd',
      'zip',
      'bcmath',
      'intl',
      'gmp',
      'soap',
      'sqlite3',
    ];
    expect(missingExtensions(facts, profile)).toEqual([]);
    expect(
      missingExtensions(
        facts,
        profile.filter((e) => e !== 'zip'),
      ).map((m) => m.ext),
    ).toEqual(['ext-zip']);
  });
});
