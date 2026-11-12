import { connections } from '@keelson/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOwner, startTestApp, type TestApp, type TestClient } from './testing';

let t: TestApp;
let owner: TestClient;
const AWS_SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';

beforeAll(async () => {
  t = await startTestApp();
  owner = await setupOwner(t, true);
});
afterAll(async () => {
  await t?.stop();
});

describe('demo workspace, connections and doctor', () => {
  it('seeds the demo fleet when the wizard asks for it', async () => {
    const res = await owner.get('/api/v1/servers');
    const names = res.body.items.map((s: { name: string }) => s.name);
    expect(names).toEqual(
      expect.arrayContaining(['sekela-staging-bitnami', 'sekela-production-bitnami', 'legacy-crm']),
    );
    expect((await owner.get('/api/v1/auth/session')).body.workspace.isDemo).toBe(true);
  });

  it('tests and stores AWS credentials encrypted (fake Lightsail)', async () => {
    const res = await owner.request({
      method: 'PUT',
      url: '/api/v1/connections/aws',
      payload: {
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: AWS_SECRET,
        region: 'eu-central-1',
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.test.ok).toBe(true);
    expect(res.raw.body).not.toContain(AWS_SECRET);
    const rows = await t.ctx.db.select().from(connections);
    expect(JSON.stringify(rows)).not.toContain(AWS_SECRET);
  });

  it('lists Lightsail instances and marks the registered ones', async () => {
    const res = await owner.get('/api/v1/integrations/lightsail/instances?region=eu-central-1');
    const staging = res.body.items.find(
      (i: { name: string }) => i.name === 'sekela-staging-bitnami',
    );
    expect(staging.publicIp).toBe('35.158.230.232');
    expect(staging.registered).toBe(true);
  });

  it('shows the least-privilege IAM policy', async () => {
    const res = await owner.get('/api/v1/integrations/aws/policy');
    const actions = res.body.policy.Statement.flatMap((s: { Action: string[] }) => s.Action);
    expect(actions).toContain('lightsail:AttachStaticIp');
    expect(actions.some((a: string) => a === '*' || a === 'lightsail:*')).toBe(false);
  });

  it('runs doctor checks', async () => {
    const res = await owner.get('/api/v1/system/doctor');
    const byName = Object.fromEntries(
      res.body.checks.map((c: { name: string; status: string }) => [c.name, c.status]),
    );
    expect(byName.Database).toBe('ok');
    expect(byName.Migrations).toBe('ok');
    expect(byName['AWS connection']).toBe('ok');
  });
});

describe('demo extensions and profiles', () => {
  it('seeds real discovery findings and the Sekela staging profile', async () => {
    const servers = await owner.get('/api/v1/servers');
    const staging = servers.body.items.find(
      (s: { name: string }) => s.name === 'sekela-staging-bitnami',
    );
    expect(staging.policyStatus).toBe('non_compliant');
    const findings = await owner.get(`/api/v1/findings?serverId=${staging.id}`);
    const rules = findings.body.items.map((f: { rule: string }) => f.rule);
    expect(rules).toEqual(expect.arrayContaining(['drift.chmod_777', 'php.end_of_life']));
    const profiles = await owner.get('/api/v1/profiles');
    expect(profiles.body.items.map((p: { name: string }) => p.name)).toContain('sekela-staging');
  });

  it('versions profiles and rejects invalid ones', async () => {
    const tpl = await owner.get('/api/v1/profile-templates/sekela-staging');
    const spec = { ...tpl.body.spec, layout: { ...tpl.body.spec.layout, keepReleases: 6 } };
    const v2 = await owner.request({
      method: 'PUT',
      url: '/api/v1/profiles/sekela-staging',
      payload: { spec },
    });
    expect(v2.status).toBe(200);
    expect(v2.body.version).toBe(2);
    const bad = await owner.post('/api/v1/profiles', {
      spec: {
        ...spec,
        name: 'bad',
        layout: { ...spec.layout, baseDirectory: '/var/www/x/current' },
      },
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body.error.details)).toContain('layout.baseDirectory');
    const dup = await owner.post('/api/v1/profiles', { spec });
    expect(dup.status).toBe(409);
  });
});
