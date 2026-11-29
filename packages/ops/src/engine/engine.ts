/**
 * The workflow engine (Part E.7). A run is a persisted state machine:
 *   queued → running → (waiting_approval | paused) → succeeded | failed | cancelled | rolled_back
 * Steps execute in order, each idempotent (idempotency key per step) and audited. On restart, runs
 * resume from the last committed step; a destructive step that may have started is never repeated
 * without a fresh approval.
 */
import type { Readable } from 'node:stream';
import {
  auditEvents,
  type Db,
  migrations,
  runEvents,
  runSteps,
  runs,
  secrets,
  servers,
  sshKeys,
  workspaces,
} from '@tulia/db';
import type { Vault } from '@tulia/db/crypto';
import type { GitHubClient, LightsailClient, Notification } from '@tulia/integrations';
import { and, asc, eq } from 'drizzle-orm';
import { remoteFileInfo } from '../catalog/backup';
import type { AnyOperation, OpContext, ServerRow } from '../catalog/types';
import { Redactor } from '../redact';
import { inputHash, loadScript } from '../scripts';
import type { RemoteExecutor, Target } from '../ssh/executor';
import { checkApproval, consumeApproval } from './approvals';
import { StreamRedactor } from './stream-redactor';

export interface EngineDeps {
  db: Db;
  vault: Vault;
  /** Executor for a server: fake for simulated servers, ssh2 otherwise. */
  executorFor: (server: ServerRow | null) => RemoteExecutor;
  lightsail: (workspaceId: string) => Promise<LightsailClient | null>;
  github: (workspaceId: string) => Promise<GitHubClient | null>;
  /** TULIA_ALLOW_REMOTE=1 */
  allowRemote: boolean;
  notify?: (workspaceId: string, n: Notification) => Promise<void>;
  /** Called once a run reaches a final state (migration status, go-live notifications). */
  onFinish?: (run: typeof runs.$inferSelect) => Promise<void>;
  logger?: { info: (o: object, m: string) => void; error: (o: object, m: string) => void };
}

export class RemoteNotAllowedError extends Error {}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'rolled_back']);

export class Engine {
  private readonly running = new Map<string, AbortController>();

  constructor(
    private readonly deps: EngineDeps,
    private readonly registry: Map<string, AnyOperation>,
  ) {}

  operation(id: string): AnyOperation {
    const op = this.registry.get(id);
    if (!op) throw new Error(`Unknown operation ${id}`);
    return op;
  }

  async event(
    workspaceId: string,
    runId: string,
    type: string,
    payload: Record<string, unknown> = {},
  ) {
    await this.deps.db.insert(runEvents).values({ workspaceId, runId, type, payload });
  }

  /** Requests cancellation; the current step is aborted and the run ends as cancelled. */
  async cancel(runId: string): Promise<void> {
    await this.deps.db.update(runs).set({ cancelRequested: true }).where(eq(runs.id, runId));
    this.running.get(runId)?.abort();
  }

  async executeRun(runId: string): Promise<string> {
    const { db } = this.deps;
    if (this.running.has(runId)) return 'running';
    const controller = new AbortController();
    this.running.set(runId, controller);
    try {
      const [run] = await db.select().from(runs).where(eq(runs.id, runId));
      if (!run) throw new Error(`Run ${runId} not found`);
      if (TERMINAL.has(run.state)) return run.state;

      await this.setRunState(run.workspaceId, runId, 'running', {
        startedAt: run.startedAt ?? new Date(),
      });
      const steps = await db
        .select()
        .from(runSteps)
        .where(eq(runSteps.runId, runId))
        .orderBy(asc(runSteps.position));
      const runState: Record<string, unknown> = {
        ...(run.summary.state as Record<string, unknown> | undefined),
      };

      for (const step of steps) {
        if (step.status === 'succeeded' || step.status === 'skipped') continue;
        const [fresh] = await db.select().from(runs).where(eq(runs.id, runId));
        if (fresh?.cancelRequested)
          return this.finish(run.workspaceId, runId, 'cancelled', 'Cancelled by a user.');

        // A destructive or go-live step found mid-flight after a restart is not repeated blindly.
        if (step.status === 'running' && (step.tier === 'destructive' || step.tier === 'cutover')) {
          await db
            .update(runSteps)
            .set({
              status: 'waiting_approval',
              error: 'Interrupted while running. Approve again to retry this step.',
            })
            .where(eq(runSteps.id, step.id));
          return this.waitForApproval(
            run,
            step.id,
            step.title,
            'Interrupted while running; needs a fresh approval to retry.',
          );
        }

        const approval = await checkApproval(db, fresh ?? run, step);
        if (!approval.ok) {
          await db
            .update(runSteps)
            .set({ status: 'waiting_approval' })
            .where(eq(runSteps.id, step.id));
          return this.waitForApproval(run, step.id, step.title, approval.reason);
        }
        if (approval.approvalId && (step.tier === 'destructive' || step.tier === 'cutover')) {
          await consumeApproval(db, approval.approvalId, runId);
        }

        const ok = await this.runStep(run, step, runState, controller.signal);
        await db
          .update(runs)
          .set({ summary: { ...run.summary, state: runState } })
          .where(eq(runs.id, runId));
        if (!ok) {
          const [after] = await db.select().from(runs).where(eq(runs.id, runId));
          if (after?.cancelRequested)
            return this.finish(run.workspaceId, runId, 'cancelled', 'Cancelled by a user.');
          return this.finish(
            run.workspaceId,
            runId,
            'failed',
            `${step.title} failed. Nothing after it ran.`,
          );
        }
      }
      return this.finish(run.workspaceId, runId, 'succeeded');
    } finally {
      this.running.delete(runId);
    }
  }

  private async waitForApproval(
    run: typeof runs.$inferSelect,
    stepId: string,
    title: string,
    reason: string,
  ) {
    await this.setRunState(run.workspaceId, run.id, 'waiting_approval');
    await this.event(run.workspaceId, run.id, 'step.waiting_approval', { stepId, title, reason });
    await this.deps.notify?.(run.workspaceId, {
      event: 'approval.requested',
      title: `Approval needed: ${title}`,
      body: `${run.title} is waiting. ${reason}`,
      link: `/runs/${run.id}`,
      severity: 'warning',
    });
    return 'waiting_approval';
  }

  private async setRunState(
    workspaceId: string,
    runId: string,
    state: (typeof runs.$inferSelect)['state'],
    extra: Partial<typeof runs.$inferInsert> = {},
  ) {
    await this.deps.db
      .update(runs)
      .set({ state, ...extra })
      .where(eq(runs.id, runId));
    await this.event(workspaceId, runId, 'run.state', { state });
  }

  private async finish(
    workspaceId: string,
    runId: string,
    state: 'succeeded' | 'failed' | 'cancelled',
    error?: string,
  ) {
    await this.setRunState(workspaceId, runId, state, {
      finishedAt: new Date(),
      error: error ?? null,
    });
    const [run] = await this.deps.db.select().from(runs).where(eq(runs.id, runId));
    if (run) await this.deps.onFinish?.(run).catch(() => {});
    if (state === 'failed') {
      await this.deps.notify?.(workspaceId, {
        event: 'run.failed',
        title: `Run failed: ${run?.title ?? runId}`,
        body: error ?? 'A step failed.',
        link: `/runs/${runId}`,
        severity: 'critical',
      });
    }
    return state;
  }

  /** Executes one step with retries. Returns true on success. */
  private async runStep(
    run: typeof runs.$inferSelect,
    step: typeof runSteps.$inferSelect,
    runState: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { db } = this.deps;
    const op = this.operation(step.operationId);
    const maxAttempts =
      op.tier === 'destructive' || op.tier === 'cutover' ? 1 : 1 + (op.retries ?? 1);
    const scriptHash = op.script ? loadScript(op.script).sha256 : null;
    const iHash = inputHash(step.input);
    const roles = await this.roles(run);
    // A step may target a server that did not exist when the run was created (CREATE_INSTANCE).
    const server = step.serverId
      ? ((await db.select().from(servers).where(eq(servers.id, step.serverId)))[0] ?? null)
      : step.role === 'target'
        ? roles.target
        : step.role === 'source'
          ? roles.source
          : null;
    if (server && !step.serverId)
      await db.update(runSteps).set({ serverId: server.id }).where(eq(runSteps.id, step.id));

    for (let attempt = step.attempt + 1; attempt <= step.attempt + maxAttempts; attempt++) {
      const redactor = new Redactor();
      const stream = new StreamRedactor(redactor);
      let output = '';
      let pending = '';
      let lastFlush = Date.now();
      const flush = async (force = false) => {
        if (!pending || (!force && Date.now() - lastFlush < 300 && pending.length < 8192)) return;
        const text = pending;
        pending = '';
        lastFlush = Date.now();
        await this.event(run.workspaceId, run.id, 'log', { stepId: step.id, text });
      };
      const log = (chunk: string) => {
        const safe = stream.push(chunk);
        if (!safe) return;
        output += safe;
        pending += safe;
        void flush();
      };

      await db
        .update(runSteps)
        .set({
          status: 'running',
          attempt,
          startedAt: new Date(),
          scriptHash,
          inputHash: iHash,
          error: null,
        })
        .where(eq(runSteps.id, step.id));
      await this.event(run.workspaceId, run.id, 'step.started', {
        stepId: step.id,
        title: step.title,
        attempt,
      });

      const ctx: OpContext = {
        db,
        vault: this.deps.vault,
        workspaceId: run.workspaceId,
        server,
        executor: this.deps.executorFor(server),
        lightsail: async () => this.guardClient(await this.deps.lightsail(run.workspaceId), 'AWS'),
        github: async () => this.guardClient(await this.deps.github(run.workspaceId), 'GitHub'),
        secret: async (name) => {
          const [row] = await db
            .select()
            .from(secrets)
            .where(and(eq(secrets.workspaceId, run.workspaceId), eq(secrets.name, name)));
          if (!row) throw new Error(`Secret ${name} is not set in this workspace.`);
          const value = await this.deps.vault.decrypt(row.valueEnc);
          redactor.addSecret(value);
          return value;
        },
        redactor,
        log: (line) => log(line.endsWith('\n') ? line : `${line}\n`),
        signal,
        runState,
        runId: run.id,
        actorId: run.createdBy,
        roles,
        connect: async (other) => {
          const executor = this.deps.executorFor(other);
          return { executor, target: await this.target(other, executor) };
        },
        notify: async (n) => {
          await this.deps.notify?.(run.workspaceId, n);
        },
        assertRemoteAllowed: async () => {
          if (server) await this.assertRemoteAllowed(server, this.deps.executorFor(server));
        },
      };

      let outcome: 'succeeded' | 'failed';
      let error: string | null = null;
      let result: Record<string, unknown> | null = null;
      let changes: string[] = [];
      try {
        const res = await this.invoke(op, step.input, ctx, log);
        result = res.output as Record<string, unknown>;
        changes = res.changes;
        if (op.persist) await op.persist(res.output, step.input, ctx);
        outcome = 'succeeded';
      } catch (err) {
        outcome = 'failed';
        error = redactor.redact((err as Error).message);
        log(`\n✗ ${error}\n`);
      }
      const tail = stream.flush();
      if (tail) {
        output += tail;
        pending += tail;
      }
      await flush(true);

      await db
        .update(runSteps)
        .set({
          status: outcome,
          output: output.slice(-1_000_000),
          result,
          changes,
          error,
          finishedAt: new Date(),
        })
        .where(eq(runSteps.id, step.id));
      await this.event(run.workspaceId, run.id, 'step.finished', {
        stepId: step.id,
        status: outcome,
        attempt,
        changes,
        error,
      });
      await db.insert(auditEvents).values({
        workspaceId: run.workspaceId,
        actorId: run.createdBy,
        actorLabel: run.createdBy ? 'user' : 'system',
        action: 'operation.executed',
        targetType: server ? 'server' : 'workspace',
        targetId: server?.id ?? run.workspaceId,
        metadata: {
          runId: run.id,
          stepKey: step.stepKey,
          operationId: op.id,
          tier: op.tier,
          scriptSha256: scriptHash,
          inputSha256: iHash,
          attempt,
          result: outcome,
          ...(error ? { error } : {}),
        },
      });
      if (outcome === 'succeeded') return true;
      if (signal.aborted) return false;
    }
    return false;
  }

  private guardClient<T extends { kind: string }>(client: T | null, label: string): T {
    if (!client) throw new Error(`${label} is not connected in this workspace.`);
    if (client.kind !== 'fake' && !this.deps.allowRemote) {
      throw new RemoteNotAllowedError(
        `${label} calls are disabled. Set TULIA_ALLOW_REMOTE=1 to allow changes to real infrastructure.`,
      );
    }
    return client;
  }

  /** Runs an operation: validates, then executes its script or its API logic. */
  private async invoke(
    op: AnyOperation,
    rawInput: unknown,
    ctx: OpContext,
    log: (s: string) => void,
  ) {
    const input = op.input.parse(rawInput);
    if (op.execute) {
      const res = await op.execute(input, ctx);
      return { output: op.output.parse(res.output), changes: res.changes };
    }
    if (!op.script || !op.parse) throw new Error(`${op.id} has no script or execute function`);
    if (!ctx.server) throw new Error(`${op.id} needs a server`);
    const target = await this.target(ctx.server, ctx.executor);
    const args = op.args ? await op.args(input, ctx) : [];
    const stdin = op.stdin ? await op.stdin(input, ctx) : undefined;
    const res = await ctx.executor.exec(target, {
      script: loadScript(op.script).content,
      args,
      ...(stdin === undefined ? {} : { stdin }),
      timeoutMs: op.timeoutMs,
      sudo: op.privilege !== 'user',
      signal: ctx.signal,
      onOutput: (chunk) => log(chunk),
    });
    if (res.code !== 0) {
      const lastLines = res.stderr.trim().split('\n').slice(-3).join(' ').trim();
      throw new Error(lastLines || `The script exited with code ${res.code}.`);
    }
    const output = op.output.parse(await op.parse(res.stdout, input, ctx));
    const changes = [
      ...res.stdout
        .split('\n')
        .filter((l) => l.startsWith('::change:: '))
        .map((l) => l.slice(11).trim()),
      ...(op.changes ? op.changes(output, input) : []),
    ];
    return { output, changes };
  }

  /** Builds the SSH target, enforcing pinning and the remote-execution policy (Part B.3 #3, #6). */
  async target(server: ServerRow, executor: RemoteExecutor): Promise<Target> {
    const { db } = this.deps;
    if (!server.hostKeyPinnedAt || !server.hostKeyFingerprint) {
      throw new Error(
        `The identity of ${server.name} (its host key) is not confirmed. Confirm it on the server page first.`,
      );
    }
    await this.assertRemoteAllowed(server, executor);
    if (executor.kind === 'fake') {
      return {
        host: server.host,
        port: server.port,
        username: server.sshUser ?? 'root',
        privateKey: '',
        hostKeyFingerprint: server.hostKeyFingerprint,
      };
    }
    if (!server.sshKeyId) throw new Error(`${server.name} has no SSH key assigned.`);
    const [key] = await db.select().from(sshKeys).where(eq(sshKeys.id, server.sshKeyId));
    if (!key) throw new Error(`The SSH key for ${server.name} no longer exists.`);
    return {
      host: server.host,
      port: server.port,
      username: server.sshUser ?? 'root',
      privateKey: await this.deps.vault.decrypt(key.privateKeyEnc),
      hostKeyFingerprint: server.hostKeyFingerprint,
    };
  }

  /**
   * Finds a backup on a server for download, under the same identity and allowlist rules as a step.
   * The file must still match its recorded checksum. `bytes` is null for simulated servers, whose
   * files have no real contents. Returns null when the file is gone or no longer matches.
   */
  async findBackup(
    server: ServerRow,
    file: { path: string; sha256: string },
  ): Promise<{ bytes: number | null; open: () => Promise<Readable> } | null> {
    const executor = this.deps.executorFor(server);
    const target = await this.target(server, executor);
    const open = () => executor.readFile(target, file.path, { sudo: true });
    if (executor.kind === 'fake') return { bytes: null, open };
    const info = await remoteFileInfo(executor, target, file.path, true);
    return info.exists && info.sha256 === file.sha256 ? { bytes: info.bytes, open } : null;
  }

  private async roles(run: typeof runs.$inferSelect) {
    if (!run.migrationId) return { migrationId: null, source: null, target: null };
    const [m] = await this.deps.db
      .select()
      .from(migrations)
      .where(eq(migrations.id, run.migrationId));
    if (!m) return { migrationId: run.migrationId, source: null, target: null };
    const load = async (id: string | null) =>
      id
        ? ((await this.deps.db.select().from(servers).where(eq(servers.id, id)))[0] ?? null)
        : null;
    return {
      migrationId: m.id,
      source: await load(m.sourceServerId),
      target: await load(m.targetServerId),
    };
  }

  /** Part B.3 #6: real servers only with TULIA_ALLOW_REMOTE=1 and the host on the allowlist. */
  async assertRemoteAllowed(server: ServerRow, executor: RemoteExecutor): Promise<void> {
    if (executor.kind !== 'ssh') return;
    if (!this.deps.allowRemote) {
      throw new RemoteNotAllowedError(
        'Remote operations are disabled. Set TULIA_ALLOW_REMOTE=1 to allow them.',
      );
    }
    const [ws] = await this.deps.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, server.workspaceId));
    const allow = ws?.settings.remoteAllowlist ?? [];
    if (!allow.includes(server.host)) {
      throw new RemoteNotAllowedError(
        `${server.host} is not in this workspace's Allowed servers (Settings → Workspace).`,
      );
    }
  }

  /** Runs still marked running/queued after a restart (called by the worker on boot). */
  async resumable(): Promise<string[]> {
    const rows = await this.deps.db.select({ id: runs.id, state: runs.state }).from(runs);
    return rows.filter((r) => r.state === 'running' || r.state === 'queued').map((r) => r.id);
  }
}
