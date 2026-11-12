import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const hook = join(import.meta.dirname, '../../.githooks/commit-msg');

function check(message: string): number {
  const file = join(mkdtempSync(join(tmpdir(), 'keelson-hook-')), 'MSG');
  writeFileSync(file, message);
  return spawnSync('bash', [hook, file]).status ?? -1;
}

describe('commit-msg hook (Part A.3)', () => {
  it('accepts a normal conventional commit', () => {
    expect(check('feat(api): add servers endpoint\n\nBody explaining why.\n')).toBe(0);
  });

  it.each([
    'feat: x\n\nCo-Authored-By: Someone <a@b.c>\n',
    'feat: x\n\nco-authored-by: someone\n',
    'feat: x\n\nGenerated with: some tool\n',
    'feat: x\n\nclaude-session: https://example.invalid/abc\n',
    'feat: x\n\n🤖 Generated with Claude Code\n',
  ])('rejects attribution trailers: %j', (message) => {
    expect(check(message)).toBe(1);
  });
});
