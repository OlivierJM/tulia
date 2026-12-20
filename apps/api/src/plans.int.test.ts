import { findings, migrations, servers } from '@tulia/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOwner, startTestApp, type TestApp, TestClient } from './testing';

let t: TestApp;
let owner: TestClient;
let approver: TestClient;
let migrationId: string;
let sourceId: string;
let stageId: string;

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

  it('requests one plan approval plus individual destructive and go-live approvals', async () => {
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

  it('requires the server name typed for destructive and go-live approvals', async () => {
    const inbox = await approver.get('/api/v1/approvals');
    const a = inbox.body.items.find(
      (x: { stepKey: string; migrationId: string }) =>
        x.stepKey === 'cutover' && x.migrationId === migrationId,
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

  it('keeps a regenerated plan current so its approvals can be requested', async () => {
    const before = await owner.get(`/api/v1/migrations/${migrationId}`);
    const regenerated = await owner.post(`/api/v1/migrations/${migrationId}/plans`);
    expect(regenerated.status, JSON.stringify(regenerated.body)).toBeLessThan(300);
    const m = await owner.get(`/api/v1/migrations/${migrationId}`);
    expect(m.body.plan.version).toBe(before.body.plan.version + 1);
    expect(m.body.plan.status).not.toBe('superseded');
    const requested = await owner.post(`/api/v1/plans/${m.body.plan.id}/request-approvals`);
    expect(requested.status, JSON.stringify(requested.body)).toBe(200);
    expect(requested.body.created).toBeGreaterThan(0);
  });

  it('puts the stage back to Plan when a new version replaces one that had stages run', async () => {
    const regenerateAt = async (stage: 'prepare' | 'restore' | 'rehearse' | 'cutover') => {
      await t.ctx.db.update(migrations).set({ stage }).where(eq(migrations.id, migrationId));
      await owner.post(`/api/v1/migrations/${migrationId}/plans`);
      return (await owner.get(`/api/v1/migrations/${migrationId}`)).body.stage;
    };
    expect(await regenerateAt('prepare')).toBe('plan');
    expect(await regenerateAt('restore')).toBe('plan');
    expect(await regenerateAt('rehearse')).toBe('plan');
    // Traffic may already have moved: go-live stays on screen.
    expect(await regenerateAt('cutover')).toBe('cutover');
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
  it('runs Set up new server, which creates and registers the new instance, then gates Restore', async () => {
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
    stageId = id;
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

    // A real instance reports its host key a few minutes after it is running.
    const session = (await owner.get('/api/v1/auth/session')).body;
    const ls = (await t.ctx.integrations.fakesFor(session.workspace.id)).lightsail;
    ls.state.hostKeysPendingCalls = 3;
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
    expect(ls.state.hostKeysPendingCalls).toBe(0);
    const ws = (await owner.get('/api/v1/workspace')).body;
    expect(ws.settings.remoteAllowlist).toContain(target.host);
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

    // Rehearsals: the second fails, so go-live stays locked after one pass.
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
    expect(locked.body.error.message).toMatch(/2 successful test deploys .* 1 so far/);

    // Retry from the failed step: the second test deploy passes and go-live unlocks. This time GitHub
    // refuses the on-demand start (workflow not on the default branch), so a push starts it.
    const repo = gh.repos.get('Support-Education/sekela_backend')!;
    repo.defaultBranch = 'develop';
    gh.dispatchOnlyOnDefaultBranch = true;
    const findPushRun = gh.findPushRun.bind(gh);
    let pushed = false;
    gh.findPushRun = async (r, wf, branch, since) => {
      if (!pushed) {
        pushed = true;
        return null; // first look: nobody has pushed yet
      }
      if (!gh.pushRuns.length) gh.simulatePush(r, wf, branch);
      return findPushRun(r, wf, branch, since);
    };
    expect((await owner.post(`/api/v1/runs/${rehearse.body.runId}/retry`)).status).toBe(200);
    await idle();
    rr = await owner.get(`/api/v1/runs/${rehearse.body.runId}`);
    expect(
      rr.body.state,
      JSON.stringify(rr.body.steps.map((s: { error: string }) => s.error)),
    ).toBe('succeeded');
    expect(gh.pushRuns).toHaveLength(1);
    gh.dispatchOnlyOnDefaultBranch = false;
    repo.defaultBranch = 'main';
    const m3 = await owner.get(`/api/v1/migrations/${id}`);
    expect(
      m3.body.rehearsals.filter((x: { status: string }) => x.status === 'passed'),
    ).toHaveLength(2);
    expect(JSON.stringify(rr.body)).not.toContain('PRIVATE KEY');
  });

  it('cuts over, rolls back, cuts over again and signs off; the scheduler never runs on both', async () => {
    const id = stageId;
    const idle = () => (t.ctx.runner as unknown as { idle: () => Promise<void> }).idle();
    const wsId = (await owner.get('/api/v1/auth/session')).body.workspace.id;
    const ls = (await t.ctx.integrations.fakesFor(wsId)).lightsail;
    const fake = t.ctx.fakeExecutor!;
    const region = 'eu-central-1';
    const detail = async () => (await owner.get(`/api/v1/migrations/${id}`)).body;
    let m = await detail();
    const sourceInst = (
      await t.ctx.db.select().from(servers).where(eq(servers.id, m.source.id))
    )[0]!.instanceName!;
    const targetInst = (
      await t.ctx.db.select().from(servers).where(eq(servers.id, m.target.id))
    )[0]!.instanceName!;
    // The staging profile's static IP stands in for production's here: put it on this source.
    await ls.detachStaticIp(region, 'sekela-staging-ip');
    await ls.attachStaticIp(region, 'sekela-staging-ip', sourceInst);
    // Lightsail named it differently from the profile (StaticIp-1): go-live finds it by its address.
    const staticIp = ls.state.staticIps.get('sekela-staging-ip')!;
    ls.state.staticIps.delete('sekela-staging-ip');
    staticIp.name = 'StaticIp-1';
    ls.state.staticIps.set('StaticIp-1', staticIp);
    const runOk = async (runId: string) => {
      await idle();
      const r = (await owner.get(`/api/v1/runs/${runId}`)).body;
      expect(
        r.state,
        JSON.stringify(
          r.steps.map((s: { stepKey: string; error: string }) => [s.stepKey, s.error]),
        ),
      ).toBe('succeeded');
      return r;
    };
    const approveAll = async () => {
      const items = (await approver.get('/api/v1/approvals')).body.items.filter(
        (a: { migrationId: string }) => a.migrationId === id,
      );
      const names: Record<string, string> = {
        cutover: 'sekela-prod-new',
        'cutover.restore_database': 'sekela-prod-new',
        rollback: 'sekela-production-bitnami',
      };
      for (const [key, name] of Object.entries(names)) {
        const a = items.find((x: { stepKey: string }) => x.stepKey === key);
        expect(a, key).toBeTruthy();
        if (key === 'cutover') expect(a.groupSteps.length).toBeGreaterThan(5);
        const res = await approver.post(`/api/v1/approvals/${a.id}/decide`, {
          decision: 'approved',
          confirmName: name,
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
      }
    };

    // Notifications are recommended, not required, for go-live.
    expect(m.preflight.find((i: { key: string }) => i.key === 'notify')?.optional).toBe(true);
    // The readiness checklist must be green: the go-live and rollback approvals are still missing.
    expect(
      m.preflight.filter((i: { ok: boolean }) => !i.ok).map((i: { key: string }) => i.key),
    ).toEqual(['cutover_approved', 'rollback_approved']);
    const locked = await owner.post(`/api/v1/migrations/${id}/stages/cutover/run`, {
      confirm: 'sekela-prod-new',
    });
    expect(locked.status).toBe(409);
    expect(locked.body.error.message).toMatch(/Rollback approved/);

    // The test deploys ended with a comparison of both servers: same pages, tables, files and keys.
    expect(m.serverComparison.blocking).toBe(0);
    expect(m.serverComparison.checked.paths).toBeGreaterThan(1);
    expect(m.preflight.find((i: { key: string }) => i.key === 'compare')?.ok).toBe(true);
    // A blocking difference turns the item red until an approver accepts that exact report.
    const [row] = await t.ctx.db.select().from(migrations).where(eq(migrations.id, id));
    const report = {
      ...m.serverComparison,
      differences: [
        {
          kind: 'env',
          item: 'CHAPA_SECRET_KEY',
          source: 'set',
          target: 'missing',
          blocking: true,
          note: 'The key is not in the new .env.',
        },
      ],
      blocking: 1,
    };
    await t.ctx.db
      .update(migrations)
      .set({ draft: { ...row!.draft, serverComparison: report } })
      .where(eq(migrations.id, id));
    m = await detail();
    expect(m.preflight.find((i: { key: string }) => i.key === 'compare')?.ok).toBe(false);
    const stale = await approver.post(`/api/v1/migrations/${id}/comparison/accept`, {
      at: '2000-01-01T00:00:00.000Z',
    });
    expect(stale.status).toBe(409);
    const accepted = await approver.post(`/api/v1/migrations/${id}/comparison/accept`, {
      at: report.at,
      note: 'Added by hand before go-live.',
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    m = await detail();
    expect(m.preflight.find((i: { key: string }) => i.key === 'compare')?.ok).toBe(true);
    expect(m.serverComparison.accepted.note).toBe('Added by hand before go-live.');
    await approveAll();
    m = await detail();
    expect(
      m.preflight.every((i: { ok: boolean }) => i.ok),
      JSON.stringify(m.preflight),
    ).toBe(true);
    expect(
      (await owner.post(`/api/v1/migrations/${id}/stages/cutover/run`, { confirm: 'nope' })).status,
    ).toBe(400);
    const noRollbackYet = await owner.post(`/api/v1/migrations/${id}/rollback`, {
      confirm: 'sekela-production-bitnami',
    });
    expect(noRollbackYet.status).toBe(409);

    // Cutover: the static IP moves and the scheduler runs on the new server only.
    const cut = await owner.post(`/api/v1/migrations/${id}/stages/cutover/run`, {
      confirm: 'sekela-prod-new',
    });
    expect(cut.status, JSON.stringify(cut.body)).toBe(200);
    await runOk(cut.body.runId);
    expect((await ls.getStaticIp(region, 'StaticIp-1'))!.attachedTo).toBe(targetInst);
    expect(fake.schedulers.get(m.target.id)).toBe(true);
    expect(fake.schedulers.get(m.source.id)).toBe(false);
    m = await detail();
    expect(m.status).toBe('healthy');
    expect(m.stage).toBe('monitor');
    expect(m.draft.cutoverFingerprint.fingerprint).toBeTruthy();
    const target = (await owner.get(`/api/v1/servers/${m.target.id}`)).body;
    expect(target.publicIp).toBe('35.158.230.232');

    // Rollback: typed old-server name, IP and scheduler back on the old server.
    expect(
      (await owner.post(`/api/v1/migrations/${id}/rollback`, { confirm: 'sekela-prod-new' }))
        .status,
    ).toBe(400);
    const rb = await owner.post(`/api/v1/migrations/${id}/rollback`, {
      confirm: 'sekela-production-bitnami',
    });
    expect(rb.status, JSON.stringify(rb.body)).toBe(200);
    await runOk(rb.body.runId);
    expect((await ls.getStaticIp(region, 'StaticIp-1'))!.attachedTo).toBe(sourceInst);
    expect(fake.schedulers.get(m.source.id)).toBe(true);
    expect(fake.schedulers.get(m.target.id)).toBe(false);
    m = await detail();
    expect(m.status).toBe('attention');
    expect(m.rollbackWrites.newWrites).toBe(false);
    expect(
      (
        await owner.post(`/api/v1/migrations/${id}/rollback`, {
          confirm: 'sekela-production-bitnami',
        })
      ).status,
    ).toBe(409);

    // Going live again needs fresh approvals: the first ones were used.
    const again = await owner.post(`/api/v1/migrations/${id}/stages/cutover/run`, {
      confirm: 'sekela-prod-new',
    });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/Go-live approved/);
    await owner.post(`/api/v1/plans/${m.plan.id}/request-approvals`);
    await approveAll();
    const cut2 = await owner.post(`/api/v1/migrations/${id}/stages/cutover/run`, {
      confirm: 'sekela-prod-new',
    });
    expect(cut2.status, JSON.stringify(cut2.body)).toBe(200);
    await runOk(cut2.body.runId);
    expect((await ls.getStaticIp(region, 'StaticIp-1'))!.attachedTo).toBe(targetInst);

    // Replaying every scheduler toggle: never on both servers at once.
    const on = new Map<string, boolean>([
      [m.source.id, true],
      [m.target.id, false],
    ]);
    for (const e of fake.schedulerLog) {
      on.set(e.serverId, e.on);
      expect(on.get(m.source.id) && on.get(m.target.id)).toBe(false);
    }
    expect(fake.schedulerLog.length).toBeGreaterThanOrEqual(6);

    // Monitor, then sign-off hides rollback.
    const signEarly = await owner.post(`/api/v1/migrations/${id}/sign-off`, {
      confirm: 'Prepare test',
    });
    expect(signEarly.status).toBe(409);
    const mon = await owner.post(`/api/v1/migrations/${id}/stages/monitor/run`);
    const monRun = await runOk(mon.body.runId);
    expect(JSON.stringify(monRun.steps[0].output)).toContain('cert_days');
    expect(
      (await owner.post(`/api/v1/migrations/${id}/sign-off`, { confirm: 'nope' })).status,
    ).toBe(400);
    expect(
      (await owner.post(`/api/v1/migrations/${id}/sign-off`, { confirm: 'Prepare test' })).status,
    ).toBe(200);
    m = await detail();
    expect(m.stage).toBe('done');
    expect(m.signedOffAt).toBeTruthy();
    expect(
      (
        await owner.post(`/api/v1/migrations/${id}/rollback`, {
          confirm: 'sekela-production-bitnami',
        })
      ).status,
    ).toBe(409);
  });
});
