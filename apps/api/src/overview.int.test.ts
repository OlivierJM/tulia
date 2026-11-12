import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importProfile } from './services/profile-import';
import { setupOwner, startTestApp, type TestApp, type TestClient } from './testing';

let t: TestApp;
let owner: TestClient;
let wsId: string;

beforeAll(async () => {
  t = await startTestApp();
  owner = await setupOwner(t, true);
  wsId = (await owner.get('/api/v1/auth/session')).body.workspace.id;
});
afterAll(async () => {
  await t?.stop();
});

describe('overview, notifications and exports (Phase 9.1)', () => {
  it('summarises the fleet for the overview tiles', async () => {
    const res = await owner.get('/api/v1/overview');
    expect(res.status).toBe(200);
    expect(res.body.servers.total).toBeGreaterThan(0);
    expect(
      Object.values(res.body.servers.byStatus).reduce((a, b) => Number(a) + Number(b), 0),
    ).toBe(res.body.servers.total);
    expect(res.body.findings.open).toBeGreaterThan(0);
    expect(res.body.findings.bySeverity.high).toBeGreaterThan(0);
    expect(res.body.migrations.map((m: { name: string }) => m.name)).toContain(
      'Sekela staging to Nginx',
    );
    expect(res.body.pendingApprovals).toBeGreaterThan(0);
    expect(Array.isArray(res.body.recentRuns)).toBe(true);
  });

  it('lists notifications and marks them read', async () => {
    await t.ctx.integrations.notify(wsId, {
      event: 'run.failed',
      title: 'Run failed: Discovery',
      body: 'A step failed.',
      link: '/runs',
      severity: 'critical',
    });
    let res = await owner.get('/api/v1/notifications');
    expect(res.body.unread).toBeGreaterThan(0);
    expect(res.body.items[0].title).toBe('Run failed: Discovery');
    expect((await owner.post('/api/v1/notifications/read', {})).body.marked).toBeGreaterThan(0);
    res = await owner.get('/api/v1/notifications');
    expect(res.body.unread).toBe(0);
    expect(res.body.items[0].read).toBe(true);
  });

  it('exports findings as CSV with spreadsheet formulas neutralised', async () => {
    const res = await owner.get('/api/v1/findings.csv?status=open');
    expect(res.status).toBe(200);
    expect(res.raw.headers['content-type']).toContain('text/csv');
    expect(res.raw.headers['content-disposition']).toContain('keelson-findings-');
    const lines = res.raw.body.trim().split('\n');
    expect(lines[0]).toBe(
      '"severity","status","blocking","server","rule","title","message","source","created_at"',
    );
    expect(lines.length).toBeGreaterThan(1);
    expect(res.raw.body).toContain('"sekela-staging-bitnami"');
    for (const l of lines.slice(1)) expect(l).not.toMatch(/(^|,)"[=+@]/);
    const audit = await owner.get('/api/v1/audit-events?action=findings.exported');
    expect(audit.body.items.length).toBe(1);
  });
});

describe('keelson profile-import', () => {
  it('saves a profile from YAML and reports validation issues', async () => {
    const slug = (await owner.get('/api/v1/auth/session')).body.workspace.slug;
    const yaml = readFileSync(
      join(import.meta.dirname, '../../../policies/profiles/sekela-staging.yaml'),
      'utf8',
    ).replace('name: sekela-staging', 'name: sekela-production');
    const r = await importProfile(t.ctx, slug, yaml);
    expect(r).toEqual({ name: 'sekela-production', version: 1 });
    expect((await importProfile(t.ctx, slug, yaml)).version).toBe(2);
    const bad = await importProfile(t.ctx, slug, 'name: Not Valid\n');
    expect(bad.issues?.length).toBeGreaterThan(0);
    const profiles = (await owner.get('/api/v1/profiles')).body.items as { name: string }[];
    expect(profiles.map((p) => p.name)).toContain('sekela-production');
  });
});
