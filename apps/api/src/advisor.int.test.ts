import { findings } from '@keelson/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeAdvisor, sanitizeText } from './services/advisor';
import { setupOwner, startTestApp, type TestApp, type TestClient } from './testing';

let t: TestApp;
let owner: TestClient;
let findingId: string;

beforeAll(async () => {
  t = await startTestApp();
  owner = await setupOwner(t, true);
  const wsId = (await owner.get('/api/v1/auth/session')).body.workspace.id;
  const servers = (await owner.get('/api/v1/servers')).body.items as { id: string; name: string }[];
  const src = servers.find((s) => s.name === 'sekela-staging-bitnami')!;
  const [f] = await t.ctx.db
    .insert(findings)
    .values({
      workspaceId: wsId,
      serverId: src.id,
      source: 'drift',
      rule: 'drift.test_advisor',
      severity: 'high',
      title: 'Deploy script on sekela-staging-bitnami uses StrictHostKeyChecking no',
      message: 'ssh to 35.158.230.232 skips host key checks; contact ops@sekela.app',
      evidence: {
        file: '/opt/bitnami/deploy.sh',
        line: 'DB_PASSWORD=hunter2-supersecret ssh -o StrictHostKeyChecking=no bitnami@35.158.230.232',
      },
      blocking: false,
    })
    .returning();
  findingId = f!.id;
});
afterAll(async () => {
  await t?.stop();
});

describe('optional AI advisor (Phase 9.3)', () => {
  it('is unavailable unless the instance enables it', async () => {
    t.ctx.advisor = null;
    expect((await owner.get('/api/v1/advisor')).body).toMatchObject({
      available: false,
      enabled: false,
    });
    expect((await owner.post(`/api/v1/findings/${findingId}/explain`)).status).toBe(404);
  });

  it('stays off until an owner switches it on for the workspace', async () => {
    t.ctx.advisor = new FakeAdvisor();
    expect((await owner.get('/api/v1/advisor')).body).toMatchObject({
      available: true,
      enabled: false,
    });
    expect((await owner.post(`/api/v1/findings/${findingId}/explain`)).status).toBe(409);
    expect((await owner.patch('/api/v1/workspace', { aiAdvisor: true })).status).toBe(200);
    expect((await owner.get('/api/v1/advisor')).body.enabled).toBe(true);
  });

  it('explains a finding from sanitized input and returns validated advice', async () => {
    const fake = t.ctx.advisor as FakeAdvisor;
    const res = await owner.post(`/api/v1/findings/${findingId}/explain`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.advice.risk).toBe('high');
    expect(res.body.disclaimer).toMatch(/never runs them/);
    const sent = JSON.stringify(fake.received.at(-1));
    expect(sent).not.toContain('35.158.230.232');
    expect(sent).not.toContain('sekela-staging-bitnami');
    expect(sent).not.toContain('ops@sekela.app');
    expect(sent).not.toContain('hunter2-supersecret');
    expect(sent).toContain('[ip]');
    expect(sent).toContain('[server]');
    expect(sent).toContain('StrictHostKeyChecking');
    const audit = await owner.get('/api/v1/audit-events?action=advisor.explained');
    expect(audit.body.items).toHaveLength(1);
  });

  it('shows nothing when the answer fails validation', async () => {
    const fake = t.ctx.advisor as FakeAdvisor;
    fake.nextRaw = { summary: '', risk: 'catastrophic', checks: 'rm -rf /' };
    const res = await owner.post(`/api/v1/findings/${findingId}/explain`);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('advisor_failed');
    expect(JSON.stringify(res.body)).not.toContain('rm -rf');
  });

  it('sanitizes text', () => {
    expect(sanitizeText('host 10.0.0.1/24 for web-1, mail a@b.co', ['web-1'])).toBe(
      'host [ip] for [server], mail [email]',
    );
  });
});
