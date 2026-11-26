import { describe, expect, it } from 'vitest';
import { Redactor, redact } from './redact';

describe('redact', () => {
  it.each([
    ['DB_PASSWORD=hunter2hunter2', 'DB_PASSWORD=[REDACTED]'],
    ['APP_KEY=base64:abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG=', 'APP_KEY=[REDACTED]'],
    ['mysql://root:s3cr3t@localhost/db', 'mysql://root:[REDACTED]@localhost/db'],
    ["CREATE USER x IDENTIFIED BY 'pw123456'", "CREATE USER x IDENTIFIED BY '[REDACTED]'"],
    ['fastcgi_param DB_SECRET abc123;', 'fastcgi_param DB_SECRET [REDACTED];'],
    ['token: ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'token: [REDACTED]'],
  ])('%s', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it('removes private key blocks', () => {
    const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\ndef\n-----END OPENSSH PRIVATE KEY-----';
    expect(redact(`before\n${key}\nafter`)).toBe('before\n[REDACTED PRIVATE KEY BLOCK]\nafter');
  });

  it('does not mistake prose about .env keys for an nginx env directive', () => {
    expect(redact('MEDIUM   Duplicate .env keys (1)')).toBe('MEDIUM   Duplicate .env keys (1)');
    expect(redact('    env APP_KEY abc;')).toBe('    env APP_KEY [REDACTED];');
  });

  it('keeps discovery placeholders and plain facts', () => {
    expect(redact('DB_PASSWORD=<hidden>\nPHP 8.1.18 (cli)')).toBe(
      'DB_PASSWORD=<hidden>\nPHP 8.1.18 (cli)',
    );
  });

  it('replaces known secret values anywhere', () => {
    const r = new Redactor();
    r.addSecret('Zq9-very-unusual-value');
    expect(r.redact('output contains Zq9-very-unusual-value in the middle')).toBe(
      'output contains [REDACTED] in the middle',
    );
  });

  it('does not hide check results named passed, passes or passing', () => {
    const out = redact(
      '::result:: passed=0\npasses: 2\npassing=1\nDB_PASSWORD=hunter22\nREDIS_PASS=abc123',
    );
    expect(out).toContain('passed=0');
    expect(out).toContain('passes: 2');
    expect(out).toContain('passing=1');
    expect(out).toContain('DB_PASSWORD=[REDACTED]');
    expect(out).toContain('REDIS_PASS=[REDACTED]');
  });
});
