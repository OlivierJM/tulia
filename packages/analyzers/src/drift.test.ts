import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDiscoveryReport } from './discovery/parse';
import { loadDriftRules, scanDrift } from './drift';

const root = join(import.meta.dirname, '../../..');
const rules = loadDriftRules(readFileSync(join(root, 'policies/drift-rules.yaml'), 'utf8'));
const report = ['server', 'runtime', 'app', 'pipeline']
  .map((s) => readFileSync(join(root, `tests/fixtures/discovery/bitnami-source-${s}.txt`), 'utf8'))
  .join('\n');
const workflow = readFileSync(
  join(root, 'tests/fixtures/sekela-deployment/.github/workflows/staging.yml'),
  'utf8',
);

describe('drift scan of the Bitnami source', () => {
  const findings = scanDrift(parseDiscoveryReport(report), rules, {
    workflows: [{ file: '.github/workflows/staging.yml', content: workflow }],
  });
  const ids = findings.map((f) => f.rule);

  it('finds every drift item the plan lists', () => {
    expect(ids).toEqual(
      expect.arrayContaining([
        'drift.bitnami_path',
        'drift.chmod_777',
        'drift.strict_host_key_checking',
        'drift.app_debug',
        'drift.db_root_user',
        'drift.bare_php',
        'drift.env_duplicate_keys',
        'drift.env_bitnami_path',
      ]),
    );
  });

  it('points at the exact file and line', () => {
    const chmod = findings.find((f) => f.rule === 'drift.chmod_777')!;
    expect(chmod.evidence[0]).toMatchObject({ line: 198 });
    expect(chmod.evidence[0]!.file).toMatch(/deploy\.sh$/);
    const php = findings.find((f) => f.rule === 'drift.bare_php')!;
    expect(php.evidence[0]!.file).toMatch(/flush-opcache\.sh$/);
    expect(php.evidence[0]!.line).toBe(53);
  });

  it('ignores sudo in comments and error messages', () => {
    expect(ids).not.toContain('drift.sudo_not_allowlisted');
  });

  it('names .env keys, never values', () => {
    const env = findings.find((f) => f.rule === 'drift.env_bitnami_path')!;
    expect(env.evidence[0]!.keys).toEqual(['BACKUP_TEMP_PATH']);
    expect(JSON.stringify(findings)).not.toContain('backup-temp');
  });

  it('flags the empty known_hosts only when it is empty', () => {
    expect(ids).not.toContain('drift.ssh_known_hosts_empty');
  });
});
