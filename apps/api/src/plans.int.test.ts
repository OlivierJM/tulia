import { findings } from '@keelson/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOwner, startTestApp, type TestApp, TestClient } from './testing';

let t: TestApp;
let owner: TestClient;
let approver: TestClient;
let migrationId: string;
let sourceId: string;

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
});
afterAll(async () => {
  await t?.stop();
});

describe('migration plans and approvals (Phase 3 acceptance)', () => {
  it('generates a plan that targets PHP 8.3 with the reason', async () => {
    const servers = (await owner.get('/api/v1/servers')).body.items as {
      id: string;
      name: string;
    }[];
    sourceId = servers.find((s) => s.name === 'sekela-staging-bitnami')!.id;
    const profiles = (await owner.get('/api/v1/profiles')).body.items as {
      id: string;
      name: string;
    }[];
    const created = await owner.post('/api/v1/migrations', {
      name: 'Sekela staging to Nginx',
      sourceServerId: sourceId,
      targetName: 'sekela-staging-v2',
      profileId: profiles.find((p) => p.name === 'sekela-staging')!.id,
    });
    expect(created.status).toBe(201);
    migrationId = created.body.id;
    const plan = await owner.post(`/api/v1/migrations/${migrationId}/plans`);
    expect(plan.status).toBe(201);
    const m = await owner.get(`/api/v1/migrations/${migrationId}`);
    expect(m.body.plan.reasons.targetPhp).toBe('8.3');
    expect(m.body.plan.reasons.phpReasons.join(' ')).toMatch(
      /lcobucci\/jwt requires ~8\.1\.0 \|\| ~8\.2\.0 \|\| ~8\.3\.0/,
    );
    expect(
      m.body.plan.steps.find((s: { operationId: string }) => s.operationId === 'CREATE_INSTANCE'),
    ).toBeTruthy();
    expect(m.body.stage).toBe('plan');
  });

  it('requests one plan approval plus individual destructive and cutover approvals', async () => {
    const m = await owner.get(`/api/v1/migrations/${migrationId}`);
    const res = await owner.post(`/api/v1/plans/${m.body.plan.id}/request-approvals`);
    expect(res.body.created).toBe(1 + m.body.plan.approvalsNeeded.individual);
    const inbox = await approver.get('/api/v1/approvals');
    expect(
      inbox.body.items.some(
        (a: { tier: string; stepKey: string | null }) =>
          a.tier === 'additive' && a.stepKey === null,
      ),
    ).toBe(true);
  });

  it('lets a blocking finding prevent plan approval', async () => {
    const [f] = await t.ctx.db
      .insert(findings)
      .values({
        workspaceId: (await owner.get('/api/v1/auth/session')).body.workspace.id,
        serverId: sourceId,
        source: 'compatibility',
        rule: 'compat.test_block',
        severity: 'critical',
        title: 'Test blocker',
        message: 'x',
        blocking: true,
      })
      .returning();
    const inbox = await approver.get('/api/v1/approvals');
    const planApproval = inbox.body.items.find(
      (a: { tier: string; migrationId: string }) =>
        a.tier === 'additive' && a.migrationId === migrationId,
    );
    expect(planApproval.blockingFindings).toHaveLength(1);
    const res = await approver.post(`/api/v1/approvals/${planApproval.id}/decide`, {
      decision: 'approved',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('blocked');
    await t.ctx.db.update(findings).set({ status: 'resolved' }).where(eq(findings.id, f!.id));
    const ok = await approver.post(`/api/v1/approvals/${planApproval.id}/decide`, {
      decision: 'approved',
      comment: 'Looks right',
    });
    expect(ok.status).toBe(200);
  });

  it('stops requesters approving their own request when someone else can', async () => {
    const inbox = await owner.get('/api/v1/approvals');
    const a = inbox.body.items.find(
      (x: { operationId: string; migrationId: string }) =>
        x.operationId === 'RESTORE_DATABASE' && x.migrationId === migrationId,
    );
    const res = await owner.post(`/api/v1/approvals/${a.id}/decide`, {
      decision: 'approved',
      confirmName: 'x',
    });
    expect(res.status).toBe(403);
  });

  it('requires the server name typed for destructive and cutover approvals', async () => {
    const inbox = await approver.get('/api/v1/approvals');
    const a = inbox.body.items.find(
      (x: { operationId: string; migrationId: string }) =>
        x.operationId === 'MOVE_STATIC_IP' && x.migrationId === migrationId,
    );
    const wrong = await approver.post(`/api/v1/approvals/${a.id}/decide`, {
      decision: 'approved',
      confirmName: 'nope',
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('confirmation_mismatch');
    const rejectNoComment = await approver.post(`/api/v1/approvals/${a.id}/decide`, {
      decision: 'rejected',
    });
    expect(rejectNoComment.status).toBe(400);
  });

  it('invalidates approvals when the plan is edited', async () => {
    const m = await owner.get(`/api/v1/migrations/${migrationId}`);
    const steps = m.body.plan.steps.filter(
      (s: { key: string }) => s.key !== 'prepare.write_logrotate',
    );
    const edited = await owner.request({
      method: 'PUT',
      url: `/api/v1/plans/${m.body.plan.id}/steps`,
      payload: { steps },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.version).toBe(2);
    const after = await owner.get(`/api/v1/migrations/${migrationId}`);
    expect(after.body.plan.version).toBe(2);
    expect(after.body.approvals).toHaveLength(0);
    const all = await owner.get('/api/v1/approvals?status=all');
    const mine = (items: { migrationId: string }[]) =>
      items.filter((a) => a.migrationId === migrationId);
    expect(
      mine(all.body.items).every((a) => (a as unknown as { invalidated: boolean }).invalidated),
    ).toBe(true);
    const pending = await approver.get('/api/v1/approvals');
    expect(mine(pending.body.items)).toHaveLength(0);
    const diff = await owner.get(`/api/v1/plans/${after.body.plan.id}/diff`);
    expect(diff.body.againstVersion).toBe(1);
    expect(diff.body.removed.map((s: { key: string }) => s.key)).toEqual([
      'prepare.write_logrotate',
    ]);
  });

  it('refuses edits that change an operation tier', async () => {
    const m = await owner.get(`/api/v1/migrations/${migrationId}`);
    const steps = m.body.plan.steps.map((s: { operationId: string; tier: string }) =>
      s.operationId === 'RESTORE_DATABASE' ? { ...s, tier: 'additive' } : s,
    );
    const res = await owner.request({
      method: 'PUT',
      url: `/api/v1/plans/${m.body.plan.id}/steps`,
      payload: { steps },
    });
    expect(res.status).toBe(400);
  });
});

describe('stage runs (fake executor)', () => {
  it('runs Prepare target, which creates and registers the new instance, then gates Restore', async () => {
    const servers = (await owner.get('/api/v1/servers')).body.items as {
      id: string;
      name: string;
    }[];
    const profiles = (await owner.get('/api/v1/profiles')).body.items as {
      id: string;
      name: string;
    }[];
    const created = await owner.post('/api/v1/migrations', {
      name: 'Prepare test',
      sourceServerId: servers.find((s) => s.name === 'sekela-production-bitnami')!.id,
      targetName: 'sekela-prod-new',
      profileId: profiles.find((p) => p.name === 'sekela-staging')!.id,
    });
    const id = created.body.id;
    await owner.post(`/api/v1/migrations/${id}/plans`);
    const early = await owner.post(`/api/v1/migrations/${id}/stages/prepare/run`);
    expect(early.status).toBe(409);
    expect(early.body.error.message).toMatch(/not approved/);
    const m = await owner.get(`/api/v1/migrations/${id}`);
    await owner.post(`/api/v1/plans/${m.body.plan.id}/request-approvals`);
    const inbox = await approver.get('/api/v1/approvals');
    const planApproval = inbox.body.items.find(
      (a: { tier: string; migrationId: string }) => a.tier === 'additive' && a.migrationId === id,
    );
    expect(
      (await approver.post(`/api/v1/approvals/${planApproval.id}/decide`, { decision: 'approved' }))
        .status,
    ).toBe(200);

    const restoreFirst = await owner.post(`/api/v1/migrations/${id}/stages/restore/run`);
    expect(restoreFirst.status).toBe(409);

    const run = await owner.post(`/api/v1/migrations/${id}/stages/prepare/run`);
    expect(run.status).toBe(200);
    await (t.ctx.runner as unknown as { idle: () => Promise<void> }).idle();
    const detail = await owner.get(`/api/v1/runs/${run.body.runId}`);
    expect(
      detail.body.state,
      JSON.stringify(detail.body.steps.map((s: { error: string }) => s.error)),
    ).toBe('succeeded');
    const after = await owner.get(`/api/v1/migrations/${id}`);
    expect(after.body.target.name).toBe('sekela-prod-new');
    expect(after.body.stageRuns.prepare.state).toBe('succeeded');
    expect(after.body.stage).toBe('prepare');
    const target = (await owner.get(`/api/v1/servers/${after.body.target.id}`)).body;
    expect(target.hostKeyPinnedAt).toBeTruthy();
    expect(target.phpVersion).toBe('8.3.36');

    // Restore waits for the individual approval of RESTORE_DATABASE, then resumes.
    const restore = await owner.post(`/api/v1/migrations/${id}/stages/restore/run`);
    expect(restore.status, JSON.stringify(restore.body)).toBe(200);
    await (t.ctx.runner as unknown as { idle: () => Promise<void> }).idle();
    let r = await owner.get(`/api/v1/runs/${restore.body.runId}`);
    expect(r.body.state).toBe('waiting_approval');
    expect(
      r.body.steps.find((s: { stepKey: string }) => s.stepKey === 'restore.restore_database')
        .status,
    ).toBe('waiting_approval');
    const pendingRestore = (await approver.get('/api/v1/approvals')).body.items.find(
      (a: { stepKey: string; migrationId: string }) =>
        a.stepKey === 'restore.restore_database' && a.migrationId === id,
    );
    const decided = await approver.post(`/api/v1/approvals/${pendingRestore.id}/decide`, {
      decision: 'approved',
      confirmName: 'sekela-prod-new',
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    await (t.ctx.runner as unknown as { idle: () => Promise<void> }).idle();
    r = await owner.get(`/api/v1/runs/${restore.body.runId}`);
    expect(r.body.state, JSON.stringify(r.body.steps.map((s: { error: string }) => s.error))).toBe(
      'succeeded',
    );
    const env = r.body.steps.find((s: { stepKey: string }) => s.stepKey === 'restore.transfer_env');
    expect(env.output).toContain('APP_DEBUG');
    const m2 = await owner.get(`/api/v1/migrations/${id}`);
    expect(m2.body.stageRuns.restore.state).toBe('succeeded');
    expect(m2.body.backups.map((b: { kind: string }) => b.kind).sort()).toEqual([
      'database',
      'files',
      'release',
    ]);

    // Rehearsals: the second fails, so cutover stays locked after one pass.
    const idle = () => (t.ctx.runner as unknown as { idle: () => Promise<void> }).idle();
    const wsId = (await owner.get('/api/v1/auth/session')).body.workspace.id;
    const gh = (await t.ctx.integrations.fakesFor(wsId)).github;
    let calls = 0;
    gh.onDispatch = async () => (++calls === 2 ? 'failure' : 'success');
    const rehearse = await owner.post(`/api/v1/migrations/${id}/stages/rehearse/run`);
    expect(rehearse.status, JSON.stringify(rehearse.body)).toBe(200);
    await idle();
    let rr = await owner.get(`/api/v1/runs/${rehearse.body.runId}`);
    expect(rr.body.state).toBe('failed');
    expect(
      gh.repos.get('Support-Education/sekela_backend')!.variables.get('REHEARSAL_HOST'),
    ).toBeTruthy();
    expect(
      gh.repos.get('Support-Education/sekela_backend')!.secrets.get('DEPLOY_SSH_KEY'),
    ).toContain('PRIVATE KEY');
    expect(
      rr.body.steps.find((s: { stepKey: string }) => s.stepKey === 'rehearse.rehearsal_2').error,
    ).toMatch(/ended failure/);
    const locked = await owner.post(`/api/v1/migrations/${id}/stages/cutover/run`);
    expect(locked.status).toBe(409);
    expect(locked.body.error.message).toMatch(/2 successful rehearsals .* 1 so far/);

    // Retry from the failed step: the second rehearsal passes and cutover unlocks.
    expect((await owner.post(`/api/v1/runs/${rehearse.body.runId}/retry`)).status).toBe(200);
    await idle();
    rr = await owner.get(`/api/v1/runs/${rehearse.body.runId}`);
    expect(rr.body.state).toBe('succeeded');
    const m3 = await owner.get(`/api/v1/migrations/${id}`);
    expect(
      m3.body.rehearsals.filter((x: { status: string }) => x.status === 'passed'),
    ).toHaveLength(2);
    expect(JSON.stringify(rr.body)).not.toContain('PRIVATE KEY');
  });
});
