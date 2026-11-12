import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(import.meta.dirname, '../fixtures/sekela-deployment/.github');

/** Recorded by discovery on the staging server (tests/fixtures/sekela-deployment/README.md). */
const expected: Record<string, string> = {
  'deployment/deploy.sh': '64c313d4f92bd03d',
  'deployment/prepare.sh': 'd8be8080df342f9f',
  'deployment/hooks/after-activation.sh': '808e3fc91c909660',
  'deployment/hooks/before-activation.sh': '65a77beb5833229c',
  'deployment/hooks/flush-opcache.sh': 'ecea19d67973d5d7',
  'deployment/hooks/set-file-permissions.sh': '99479b55e36616fd',
};

describe('Sekela deployment fixtures', () => {
  it.each(Object.entries(expected))('%s is byte-for-byte the staging file', (file, prefix) => {
    const sha = createHash('sha256')
      .update(readFileSync(join(dir, file)))
      .digest('hex');
    expect(sha.slice(0, 16)).toBe(prefix);
  });
});
