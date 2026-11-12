import { describe, expect, it } from 'vitest';
import { allowsBranch, phpBranchVerdicts, readComposerFiles, satisfies } from './composer';

describe('Composer constraints', () => {
  it.each([
    ['8.1.18', '^8.1', true],
    ['9.0.0', '^8.1', false],
    ['8.3.36', '~8.1.0 || ~8.2.0 || ~8.3.0', true],
    ['8.4.27', '~8.1.0 || ~8.2.0 || ~8.3.0', false],
    ['8.4.1', '~8.1', true],
    ['8.2.0', '>=8.1 <8.3', true],
    ['8.3.0', '>=8.1 <8.3', false],
    ['8.3.0', '>=8.1,<8.4', true],
    ['8.0.2', '^7.2.5|^8.0', true],
    ['8.5.12', '^7.4 || ^8.0', true],
    ['8.1.0', '8.1.*', true],
    ['8.2.0', '8.1.*', false],
    ['8.2.7', '8.1 - 8.2', true],
    ['8.3.0', '8.1 - 8.2', false],
    ['8.3.36', '*', true],
    ['8.3.1', '>=8.1', true],
    ['8.3.1', '>= 8.1, < 8.3', false],
    ['0.9.9', '^0.9', true],
    ['0.10.0', '^0.9', false],
  ])('%s satisfies %s → %s', (v, c, expected) => {
    expect(satisfies(v, c)).toBe(expected);
  });

  it('checks branches', () => {
    expect(allowsBranch('8.3', '~8.1.0 || ~8.2.0 || ~8.3.0')).toBe(true);
    expect(allowsBranch('8.4', '~8.1.0 || ~8.2.0 || ~8.3.0')).toBe(false);
    expect(allowsBranch('8.5', '>=8.1')).toBe(true);
  });
});

describe('Sekela composer files', () => {
  const json = JSON.stringify({
    require: { php: '^8.1', 'lcobucci/jwt': '^5.3' },
    config: { platform: { php: '8.1.0' } },
  });
  const lock = JSON.stringify({
    packages: [
      {
        name: 'laravel/framework',
        version: 'v10.50.4',
        require: { php: '^8.1', 'ext-mbstring': '*' },
      },
      {
        name: 'lcobucci/jwt',
        version: '5.3.0',
        require: { php: '~8.1.0 || ~8.2.0 || ~8.3.0', 'ext-sodium': '*' },
      },
      { name: 'laravel/tinker', version: 'v2.11.1', require: { php: '^7.2.5|^8.0' } },
    ],
  });
  const facts = readComposerFiles(json, lock);

  it('reads platform and requirements', () => {
    expect(facts.platformPhp).toBe('8.1.0');
    expect(facts.extRequirements['ext-sodium']).toEqual(['lcobucci/jwt']);
  });

  it('caps PHP at 8.3 because of lcobucci/jwt', () => {
    const v = phpBranchVerdicts(facts, ['8.3', '8.4', '8.5']);
    expect(v.find((x) => x.branch === '8.3')?.allowed).toBe(true);
    expect(v.find((x) => x.branch === '8.4')?.blockers).toEqual([
      { package: 'lcobucci/jwt', constraint: '~8.1.0 || ~8.2.0 || ~8.3.0' },
    ]);
  });
});
