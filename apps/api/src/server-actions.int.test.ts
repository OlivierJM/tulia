import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOwner, startTestApp, type TestApp, TestClient } from './testing';

/** PHP versions as server actions: a one-step plan on a server, its approval, then the run. */
let t: TestApp;
let owner: TestClient;
let approver: TestClient;
let serverId: string;

const idle = () => (t.ctx.runner as unknown as { idle: () => Promise<void> }).idle();
const runState = async (id: string) => (await owner.get(`/api/v1/runs/${id}`)).body.state as string;

beforeAll(async () => {
  t = await startTestApp();
  owner = await setupOwner(t, true);
  await owner.post('/api/v1/members', {
    name: 'Ann Approver',
    email: 'ann@example.test',
    role: 'approver',
    password: 'approver password 123',
  });
  approver = new TestClient(t.app);
  await approver.post('/api/v1/auth/login', {
    email: 'ann@example.test',
    password: 'approver password 123',
  });
  const list = (await owner.get('/api/v1/servers')).body.items as { id: string; name: string }[];
  serverId = list.find((s) => s.name === 'marketing-site')!.id;
  // A fresh scan so the PHP facts come from the simulated server.
  await owner.post(`/api/v1/servers/${serverId}/discover`, {});
  await idle();
});
afterAll(async () => {
  await t?.stop();
});

describe('PHP versions on a server', () => {
  it('shows the installed branches and which one the php command runs', async () => {
    const res = await owner.get(`/api/v1/servers/${serverId}/php`);
    expect(res.status).toBe(200);
    expect(res.body.cliVersion).toBe('8.4.27');
    const b84 = res.body.branches.find((b: { branch: string }) => b.branch === '8.4');
    expect(b84).toMatchObject({ isDefault: true, allowed: true });
  });

  it('runs "make default" once someone else approves it, then rescans', async () => {
    const res = await owner.post(`/api/v1/servers/${serverId}/php-actions`, {
      action: 'set_default',
      version: '8.4',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await idle();
    expect(await runState(res.body.runId)).toBe('waiting_approval');

    const inbox = (await approver.get('/api/v1/approvals')).body.items as {
      id: string;
      planId: string;
      migrationId: string | null;
      serverName: string | null;
      operationId: string | null;
      tier: string;
    }[];
    const a = inbox.find((x) => x.planId === res.body.planId)!;
    expect(a).toMatchObject({ migrationId: null, serverName: 'marketing-site', tier: 'additive' });

    const self = await owner.post(`/api/v1/approvals/${a.id}/decide`, { decision: 'approved' });
    expect(self.status).toBe(403);

    const ok = await approver.post(`/api/v1/approvals/${a.id}/decide`, { decision: 'approved' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await idle();
    expect(await runState(res.body.runId)).toBe('succeeded');
    const run = (await owner.get(`/api/v1/runs/${res.body.runId}`)).body;
    expect(run.steps.map((s: { operationId: string }) => s.operationId)).toEqual(
      expect.arrayContaining(['SET_PHP_DEFAULT', 'DISCOVER_SERVER', 'CHECK_PHP_POLICY']),
    );
  });

  it('refuses to make a branch the policy does not allow the default', async () => {
    const res = await owner.post(`/api/v1/servers/${serverId}/php-actions`, {
      action: 'set_default',
      version: '8.1',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/not allowed by the PHP policy/);
  });

  it('refuses to remove the branch the php command runs', async () => {
    const res = await owner.post(`/api/v1/servers/${serverId}/php-actions`, {
      action: 'remove',
      version: '8.4',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/php command/);
  });

  it('needs the server name typed to approve a removal', async () => {
    const res = await owner.post(`/api/v1/servers/${serverId}/php-actions`, {
      action: 'remove',
      version: '8.2',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await idle();
    const inbox = (await approver.get('/api/v1/approvals')).body.items as {
      id: string;
      planId: string;
      tier: string;
      stepKey: string | null;
    }[];
    const a = inbox.find((x) => x.planId === res.body.planId)!;
    expect(a.tier).toBe('destructive');
    const wrong = await approver.post(`/api/v1/approvals/${a.id}/decide`, {
      decision: 'approved',
      confirmName: 'nope',
    });
    expect(wrong.status).toBe(400);
    const ok = await approver.post(`/api/v1/approvals/${a.id}/decide`, {
      decision: 'approved',
      confirmName: 'marketing-site',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await idle();
    expect(await runState(res.body.runId)).toBe('succeeded');
  });

  it('cancels the run when the approval is rejected', async () => {
    const res = await owner.post(`/api/v1/servers/${serverId}/php-actions`, {
      action: 'set_default',
      version: '8.4',
    });
    await idle();
    const inbox = (await approver.get('/api/v1/approvals')).body.items as {
      id: string;
      planId: string;
    }[];
    const a = inbox.find((x) => x.planId === res.body.planId)!;
    await approver.post(`/api/v1/approvals/${a.id}/decide`, {
      decision: 'rejected',
      comment: 'Not now',
    });
    expect(await runState(res.body.runId)).toBe('cancelled');
  });

  it('allows one PHP action at a time per server', async () => {
    const first = await owner.post(`/api/v1/servers/${serverId}/php-actions`, {
      action: 'set_default',
      version: '8.4',
    });
    expect(first.status).toBe(201);
    await idle();
    const second = await owner.post(`/api/v1/servers/${serverId}/php-actions`, {
      action: 'set_default',
      version: '8.4',
    });
    expect(second.status).toBe(409);
  });
});
