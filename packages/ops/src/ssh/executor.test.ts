import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { buildCommand, shellQuote } from './executor';

describe('shell quoting', () => {
  it.each(['simple', "it's", '$(rm -rf /)', '`id`', 'a b; c && d', "'; echo pwned; '", '\n', '*'])(
    'passes %j through bash unchanged',
    (arg) => {
      const out = execFileSync('bash', ['-c', `printf '%s' ${shellQuote(arg)}`], {
        encoding: 'utf8',
      });
      expect(out).toBe(arg);
    },
  );

  it('rejects NUL bytes', () => {
    expect(() => shellQuote('a\0b')).toThrow();
  });

  it('builds a sudo -n bash -s command with quoted positional args', () => {
    expect(buildCommand(['/var/www/x', "it's"], true)).toBe(
      `sudo -n bash -s -- '/var/www/x' 'it'\\''s'`,
    );
  });
});
