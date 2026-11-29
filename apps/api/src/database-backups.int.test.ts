import { auditEvents, backups, plans } from '@tulia/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOwner, startTestApp, type TestApp, TestClient } from './testing';

/** Database backups as server actions: request, approval, dump, verification, download. */
let t: TestApp;
let owner: TestClient;
let approver: TestClient;
let operator: TestClient;
let serverId: string;
let otherId: string;

const idle = () => (t.ctx.runner as unknown as { idle: () => Promise<void> }).idle();
const request = (client: TestClient, id = serverId) =>
  client.post(`/api/v1/servers/${id}/database-backups`, {});
const list = async (id = serverId) =>
  (await owner.get(`/api/v1/servers/${id}/database-backups`)).body;

async function member(role: string) {
  const email = `${role}@example.test`;
  const password = `${role} password 123`;
  await owner.post('/api/v1/members', { name: role, email, role, password });
  const client = new TestClient(t.app);
  await client.post('/api/v1/auth/login', { email, password });
  return client;
}

async function decide(planId: string, decision: 'approved' | 'rejected') {
  const inbox = (await approver.get('/api/v1/approvals')).body.items as {
    id: string;
    planId: string;
  }[];
  const a = inbox.find((x) => x.planId === planId)!;
  const res = await approver.post(`/api/v1/approvals/${a.id}/decide`, {
    decision,
    ...(decision === 'rejected' ? { comment: 'Not now' } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await idle();
}

beforeAll(async () => {
  t = await startTestApp();
  owner = await setupOwner(t, true);
  approver = await member('approver');
  operator = await member('operator');
  const items = (await owner.get('/api/v1/servers')).body.items as { id: string; name: string }[];
  serverId = items.find((s) => s.name === 'sekela-production-bitnami')!.id;
  otherId = items.find((s) => s.name === 'marketing-site')!.id;
  for (const id of [serverId, otherId]) await owner.post(`/api/v1/servers/${id}/discover`, {});
  await idle();
  // The demo seed may hold backups; start from none so the assertions are exact.
  await t.ctx.db.delete(backups).where(eq(backups.serverId, serverId));
});
afterAll(async () => {
  await t?.stop();
});

describe('database backups on a server', () => {
  it('names the database the scan found', async () => {
    const s = await list();
    expect(s.database).toBe('sekela');
    expect(s.unavailable).toBeNull();
    expect(s.items).toEqual([]);
  });

  it('refuses a server without a known database', async () => {
    expect((await list(otherId)).unavailable).toMatch(/did not find/);
    expect((await request(owner, otherId)).status).toBe(409);
  });

  it('is not offered to a role that cannot run operations', async () => {
    expect((await request(approver)).status).toBe(403);
  });

  it('dumps and verifies once approved, and allows one change at a time', async () => {
    const res = await request(operator);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await idle();
    expect((await list()).pending).toMatchObject({ id: res.body.runId, awaitingApproval: true });
    expect((await list()).items).toEqual([]);
    expect((await request(owner)).status).toBe(409);
    await decide(res.body.planId, 'approved');
    const run = (await owner.get(`/api/v1/runs/${res.body.runId}`)).body;
    expect(run.state).toBe('succeeded');
    expect(run.steps.map((s: { operationId: string }) => s.operationId)).toEqual([
      'BACKUP_DATABASE',
      'VERIFY_BACKUP',
    ]);
    const s = await list();
    expect(s.pending).toBeNull();
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ database: 'sekela', runId: res.body.runId });
    expect(s.items[0].verifiedAt).toBeTruthy();
    // It belongs to the server, not to a migration.
    const [plan] = await t.ctx.db.select().from(plans).where(eq(plans.id, res.body.planId));
    expect(plan).toMatchObject({ serverId, migrationId: null });
  });

  it('downloads for owners and records it in the audit log', async () => {
    const b = (await list()).items[0];
    const res = await owner.get(`/api/v1/database-backups/${b.id}/download`);
    expect(res.status).toBe(200);
    expect(res.raw.headers['content-type']).toBe('application/gzip');
    expect(res.raw.headers['cache-control']).toBe('no-store');
    expect(res.raw.headers['content-disposition']).toMatch(
      /^attachment; filename="sekela-production-bitnami-sekela-\d{8}-\d{6}\.sql\.gz"$/,
    );
    const events = await t.ctx.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, 'backup.downloaded'), eq(auditEvents.targetId, b.id)));
    expect(events).toHaveLength(1);
    expect(events[0]!.metadata).toMatchObject({ serverId, database: 'sekela' });
  });

  it('refuses the download to operators, approvers and signed-out visitors', async () => {
    const url = `/api/v1/database-backups/${(await list()).items[0].id}/download`;
    expect((await operator.get(url)).status).toBe(403);
    expect((await approver.get(url)).status).toBe(403);
    expect((await new TestClient(t.app).get(url)).status).toBe(401);
  });

  it('refuses unverified backups, other kinds and paths outside the backup folder', async () => {
    const [row] = await t.ctx.db.select().from(backups).where(eq(backups.serverId, serverId));
    const add = async (over: Partial<typeof backups.$inferInsert>) => {
      const { id: _id, ...copy } = row!;
      const [b] = await t.ctx.db
        .insert(backups)
        .values({ ...copy, ...over })
        .returning();
      const res = await owner.get(`/api/v1/database-backups/${b!.id}/download`);
      await t.ctx.db.delete(backups).where(eq(backups.id, b!.id));
      return res.status;
    };
    expect(await add({ verifiedAt: null })).toBe(409);
    expect(await add({ kind: 'files' })).toBe(404);
    for (const path of ['/etc/shadow', '/var/backups/tulia/../../../etc/shadow'])
      expect(await add({ checksums: { [path]: 'a'.repeat(64) } })).toBe(409);
  });

  it('cancels when the approval is rejected', async () => {
    const res = await request(owner);
    await idle();
    await decide(res.body.planId, 'rejected');
    const s = await list();
    expect(s.pending).toBeNull();
    expect(s.items).toHaveLength(1);
  });
});
