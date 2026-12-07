import { describe, expect, it } from 'vitest';
import {
  type CompareThresholds,
  compareFacts,
  DEFAULT_COMPARE_PATHS,
  parseCounts,
  parseResponses,
  type ServerFacts,
  selectPaths,
} from './compare';

const t: CompareThresholds = {
  sizeTolerancePct: 20,
  rowTolerancePct: 5,
  rowToleranceMin: 100,
  fileTolerancePct: 5,
};

const facts = (over: Partial<ServerFacts> = {}): ServerFacts => ({
  http: { '/': { status: 200, size: 1000, contentType: 'text/html; charset=UTF-8', location: '' } },
  rows: { users: 1000, schools: 10 },
  files: { uploads: { files: 100, bytes: 5000 }, storageApp: { files: 5, bytes: 50 } },
  env: { keys: ['APP_KEY', 'DB_HOST'], empty: [] },
  ...over,
});

const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('selectPaths', () => {
  it('keeps the configured paths first, then the sample, without duplicates', () => {
    expect(selectPaths(['/', '/api'], ['/api', '/api/schools'])).toEqual([
      '/',
      '/api',
      '/api/schools',
    ]);
  });

  it('never requests payment, callback, messaging or sign-in routes', () => {
    const sampled = [
      '/api/verify_subscription_payment',
      '/api/chapa/callback',
      '/api/webhook',
      '/api/send-sms',
      '/api/login',
      '/api/password/reset',
      '/api/schools',
    ];
    expect(selectPaths([], sampled)).toEqual(['/api/schools']);
  });

  it("skips the plan's own side-effect routes, case-insensitively", () => {
    expect(selectPaths([], ['/api/students/7/Fees-Due', '/api/schools'], 60, ['fees-due'])).toEqual(
      ['/api/schools'],
    );
    expect(selectPaths([], ['/api/students/7/reminders', '/api/reports/generate'])).toEqual([]);
  });

  it('drops paths that are not plain paths and caps the list', () => {
    expect(selectPaths([], ['/a?token=x', 'relative', '/b c', '/ok'])).toEqual(['/ok']);
    expect(selectPaths(DEFAULT_COMPARE_PATHS, ['/x', '/y'], 3)).toHaveLength(3);
  });
});

describe('compareFacts', () => {
  it('finds nothing when both servers match', () => {
    expect(compareFacts(facts(), facts(), t, 'api.example.com')).toEqual([]);
  });

  it('blocks on a different status, redirect or content type', () => {
    const target = facts({
      http: {
        '/': { status: 500, size: 10, contentType: 'text/html', location: '' },
        '/a': { status: 302, size: 0, contentType: '', location: 'https://api.example.com/b' },
        '/c': { status: 200, size: 10, contentType: 'text/html', location: '' },
      },
    });
    const source = facts({
      http: {
        '/': { status: 200, size: 1000, contentType: 'text/html', location: '' },
        '/a': { status: 302, size: 0, contentType: '', location: 'http://api.example.com/login' },
        '/c': { status: 200, size: 10, contentType: 'application/json', location: '' },
      },
    });
    const d = compareFacts(source, target, t, 'api.example.com');
    expect(d.map((x) => [x.item, x.blocking, x.note])).toEqual([
      ['/', true, 'Server error on the new server.'],
      ['/a', true, 'Redirects somewhere else.'],
      ['/c', true, 'Different content type.'],
    ]);
  });

  it('never treats unanswered pages or new-server errors as a match', () => {
    const page = (status: number) => ({ '/': { status, size: 0, contentType: '', location: '' } });
    const both0 = compareFacts(facts({ http: page(0) }), facts({ http: page(0) }), t, 'x');
    expect(both0).toEqual([
      expect.objectContaining({ item: '/', source: '000', target: '000', blocking: true }),
    ]);
    const both500 = compareFacts(facts({ http: page(500) }), facts({ http: page(500) }), t, 'x');
    expect(both500).toEqual([expect.objectContaining({ item: '/', blocking: true })]);
  });

  it('ignores the scheme and host of same-site redirects', () => {
    const s = facts({
      http: {
        '/a': { status: 301, size: 0, contentType: '', location: 'http://api.example.com/b' },
      },
    });
    const n = facts({
      http: {
        '/a': { status: 301, size: 0, contentType: '', location: 'https://api.example.com/b' },
      },
    });
    expect(compareFacts(s, n, t, 'api.example.com')).toEqual([]);
  });

  it('reports size differences without blocking', () => {
    const n = facts({
      http: { '/': { status: 200, size: 2000, contentType: 'text/html', location: '' } },
    });
    const [d] = compareFacts(facts(), n, t, 'api.example.com');
    expect(d).toMatchObject({ kind: 'http', blocking: false });
  });

  it('blocks on missing or extra tables and on row counts beyond both tolerances', () => {
    const n = facts({ rows: { users: 700, extra: 1 } });
    const d = compareFacts(facts(), n, t, 'x');
    expect(d.map((x) => [x.item, x.blocking])).toEqual([
      ['schools', true],
      ['users', true],
      ['extra', true],
    ]);
  });

  it('accepts small row differences: the old server keeps taking writes', () => {
    // 50 rows apart is under rowToleranceMin; 5 of 10 is 50% but only 5 rows.
    const n = facts({ rows: { users: 950, schools: 5 } });
    const d = compareFacts(facts(), n, t, 'x');
    expect(d.every((x) => !x.blocking)).toBe(true);
    expect(d).toHaveLength(2);
  });

  it('blocks when the new server has clearly fewer files, not when it has more', () => {
    const fewer = facts({
      files: { uploads: { files: 50, bytes: 5000 }, storageApp: { files: 6, bytes: 60 } },
    });
    const d = compareFacts(facts(), fewer, t, 'x');
    expect(d.map((x) => [x.item, x.blocking])).toEqual([
      ['public/uploads (files)', true],
      ['storage/app (files)', false],
      ['storage/app (bytes)', false],
    ]);
  });

  it('compares .env key names: missing or emptied keys block, extra keys do not', () => {
    const source = facts({ env: { keys: ['APP_KEY', 'CHAPA_SECRET_KEY', 'OLD'], empty: ['OLD'] } });
    const target = facts({ env: { keys: ['APP_KEY', 'NEW'], empty: ['APP_KEY'] } });
    const d = compareFacts(source, target, t, 'x');
    expect(d.map((x) => [x.item, x.source, x.target, x.blocking])).toEqual([
      ['APP_KEY', 'set', 'empty', true],
      ['CHAPA_SECRET_KEY', 'set', 'missing', true],
      ['OLD', 'empty', 'missing', false],
      ['NEW', 'missing', 'set', false],
    ]);
  });
});

describe('parsing', () => {
  it('reads the http and row count results', () => {
    expect(parseResponses(b64('/\t200\t1234\ttext/html\t\n/a\t302\t0\t\thttps://x/b\n'))).toEqual({
      '/': { status: 200, size: 1234, contentType: 'text/html', location: '' },
      '/a': { status: 302, size: 0, contentType: '', location: 'https://x/b' },
    });
    expect(parseCounts(b64('users\t10\nschools\t2\n'))).toEqual({ users: 10, schools: 2 });
    expect(parseResponses(undefined)).toEqual({});
  });
});
