import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InlineRunner } from '@tulia/ops';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOwner, startTestApp, type TestApp, type TestClient } from './testing';

let t: TestApp;
let owner: TestClient;
const report = ['server', 'runtime', 'app', 'pipeline']
  .map((s) =>
    readFileSync(
      join(import.meta.dirname, `../../../tests/fixtures/discovery/bitnami-source-${s}.txt`),
      'utf8',
    ),
  )
  .join('\n');

beforeAll(async () => {
  t = await startTestApp();
  owner = await setupOwner(t);
});
afterAll(async () => {
  await t?.stop();
});

const idle = () => (t.ctx.runner as InlineRunner).idle();

describe('add server, pin, discover (fake executor)', () => {
  let serverId: string;

  it('refuses discovery before the host key is pinned', async () => {
    const created = await owner.post('/api/v1/servers', {
      name: 'sekela-staging-bitnami',
      host: '35.158.230.232',
      sshUser: 'bitnami',
      blueprint: 'nginx_1_23 (Bitnami)',
    });
    serverId = created.body.id;
    const res = await owner.post(`/api/v1/servers/${serverId}/discover`);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.message).toMatch(/Confirm the identity/);
  });

  it('scans and pins the host key only when the fingerprint matches', async () => {
    const scan = await owner.post(`/api/v1/servers/${serverId}/host-key/scan`);
    expect(scan.status).toBe(200);
    expect(scan.body.fingerprint).toMatch(/^SHA256:/);
    expect(scan.body.pinned).toBe(false);
    expect(scan.body.knownHostsLine).toMatch(/^35\.158\.230\.232 ssh-ed25519 /);
    const wrong = await owner.post(`/api/v1/servers/${serverId}/host-key/pin`, {
      fingerprint: 'SHA256:wrong',
    });
    expect(wrong.status).toBe(409);
    const ok = await owner.post(`/api/v1/servers/${serverId}/host-key/pin`, {
      fingerprint: scan.body.fingerprint,
    });
    expect(ok.status).toBe(200);
  });

  it('runs discovery and drift, and exposes the run with its steps', async () => {
    const res = await owner.post(`/api/v1/servers/${serverId}/discover`);
    expect(res.status).toBe(200);
    await idle();
    const run = await owner.get(`/api/v1/runs/${res.body.runId}`);
    expect(
      run.body.state,
      JSON.stringify(run.body.steps.map((x: { error: string }) => x.error)),
    ).toBe('succeeded');
    expect(run.body.steps.map((s: { operationId: string }) => s.operationId)).toEqual([
      'DISCOVER_SERVER',
      'DISCOVER_RUNTIME',
      'DISCOVER_APP',
      'DISCOVER_PIPELINE',
      'SCAN_DRIFT',
      'CHECK_PHP_POLICY',
    ]);
    expect(run.body.steps.at(-1).output).toContain('end of life');
    expect(run.body.steps[0].scriptHash).toMatch(/^[0-9a-f]{64}$/);
    const disc = await owner.get(`/api/v1/servers/${serverId}/discovery`);
    expect(disc.body.latest.data.app.currentRelease).toBe('1113');
    const server = await owner.get(`/api/v1/servers/${serverId}`);
    expect(server.body.phpVersion).toMatch(/^8\.1/);
    expect(server.body.status).toBe('blocked');
    const findings = await owner.get(`/api/v1/findings?serverId=${serverId}&status=open`);
    expect(findings.body.items.map((f: { rule: string }) => f.rule)).toContain('drift.chmod_777');
  });

  it('streams run events over SSE with Last-Event-ID resume', async () => {
    const runs = await owner.get('/api/v1/runs');
    const runId = runs.body.items.find((r: { title: string }) => r.title.startsWith('Scan'))!.id;
    const all = await owner.request({ method: 'GET', url: `/api/v1/runs/${runId}/events` });
    expect(all.raw.headers['content-type']).toMatch(/text\/event-stream/);
    const ids = [...all.raw.body.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    expect(ids.length).toBeGreaterThan(5);
    expect(all.raw.body).toContain('event: end');
    const resumed = await owner.request({
      method: 'GET',
      url: `/api/v1/runs/${runId}/events`,
      headers: { 'last-event-id': String(ids[ids.length - 2]) },
    });
    const resumedIds = [...resumed.raw.body.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    expect(resumedIds).toEqual([ids[ids.length - 1]]);
  });

  it('accepts an uploaded tulia-discover report for a server it cannot reach', async () => {
    const created = await owner.post('/api/v1/servers', {
      name: 'sekela-production-bitnami',
      host: '3.77.248.246',
      sshUser: 'bitnami',
    });
    const bad = await owner.post(`/api/v1/servers/${created.body.id}/discovery/upload`, {
      report: 'x'.repeat(200),
    });
    expect(bad.status).toBe(400);
    const res = await owner.post(`/api/v1/servers/${created.body.id}/discovery/upload`, { report });
    expect(res.status).toBe(201);
    expect(res.body.findings).toBeGreaterThan(3);
    const disc = await owner.get(`/api/v1/servers/${created.body.id}/discovery`);
    expect(disc.body.latest.source).toBe('upload');
    expect(disc.body.latest.data.database.appUserIsRoot).toBe(true);
  });

  it('lists the operation catalog with script hashes', async () => {
    const list = await owner.get('/api/v1/operations');
    const ids = list.body.items.map((o: { id: string }) => o.id);
    expect(ids).toEqual(expect.arrayContaining(['SCAN_HOST_KEY', 'DISCOVER_APP', 'SCAN_DRIFT']));
    const one = await owner.get('/api/v1/operations/DISCOVER_APP');
    expect(one.body.script).toContain('DEPLOYMENT LAYOUT');
    expect(one.body.scriptSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(one.body.tier).toBe('read');
  });
});

describe('daily fleet PHP policy check', () => {
  it('checks every discovered server and records non-compliance', async () => {
    const { runFleetPolicyCheck } = await import('./services/fleet-check');
    const runIds = await runFleetPolicyCheck(t.ctx);
    expect(runIds.length).toBeGreaterThan(0);
    const run = await owner.get(`/api/v1/runs/${runIds[0]}`);
    expect(run.body.state).toBe('succeeded');
    const findings = await owner.get('/api/v1/findings?source=php-policy&status=open');
    expect(findings.body.items.length).toBeGreaterThan(0);
    expect(findings.body.items[0].message).toMatch(/end of life|below the security floor/);
  });
});

describe('scan folder of a migrated server', () => {
  it("uses the migration profile's base directory, not a folder named after the server", async () => {
    const { migrations, serverProfiles, servers } = await import('@tulia/db');
    const { eq } = await import('drizzle-orm');
    const { discoveryStepSpecs } = await import('./routes/discovery');
    const add = async (name: string, host: string, sshUser: string) => {
      const res = await owner.post('/api/v1/servers', { name, host, sshUser });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const [row] = await t.ctx.db.select().from(servers).where(eq(servers.id, res.body.id));
      return row!;
    };
    const source = await add('folder-source', '10.0.0.21', 'bitnami');
    const target = await add('folder-target-v2', '10.0.0.22', 'admin');
    const baseOf = async () =>
      (await discoveryStepSpecs(t.ctx, target))[0]!.input.baseDirectory as string;

    // No migration yet: a guess from the server's name.
    expect(await baseOf()).toBe('/var/www/folder-target-v2');

    const [profile] = await t.ctx.db
      .insert(serverProfiles)
      .values({
        workspaceId: target.workspaceId,
        name: 'folder-profile',
        version: 1,
        spec: { layout: { baseDirectory: '/var/www/sekela' } },
      })
      .returning();
    await t.ctx.db.insert(migrations).values({
      workspaceId: target.workspaceId,
      name: 'Move folder-source to folder-target-v2',
      sourceServerId: source.id,
      targetServerId: target.id,
      profileId: profile!.id,
    });
    expect(await baseOf()).toBe('/var/www/sekela');
    // An explicit folder still wins.
    expect(
      (await discoveryStepSpecs(t.ctx, target, { baseDirectory: '/srv/app' }))[0]!.input
        .baseDirectory,
    ).toBe('/srv/app');
  });
});
