/**
 * Builds the operation engine for this process and the runner that executes runs: pg-boss (the
 * worker consumes `run.execute`) or inline (tests, KEELSON_RUNNER=inline).
 */

import { migrations, type runs } from '@keelson/db';
import {
  buildRegistry,
  Engine,
  FakeExecutor,
  InlineRunner,
  type ServerRow,
  SshExecutor,
  type WorkflowRunner,
} from '@keelson/ops';
import { eq } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import type { AppContext } from '../context';

export const RUN_QUEUE = 'run.execute';

export function createEngine(ctx: Omit<AppContext, 'engine' | 'runner' | 'registry'>) {
  const registry = buildRegistry();
  const ssh = new SshExecutor();
  // Fake mode simulates every server; servers are looked up by host for realistic reports.
  const hostIndex = new Map<string, ServerRow>();
  const fake = new FakeExecutor((host) => hostIndex.get(host));
  const engine = new Engine(
    {
      db: ctx.db,
      vault: ctx.vault,
      executorFor: (server) => {
        if (ctx.config.KEELSON_FAKE_INTEGRATIONS === '1') {
          if (server) hostIndex.set(server.host, server);
          return fake;
        }
        return ssh;
      },
      lightsail: (ws) => ctx.integrations.lightsail(ws),
      github: (ws) => ctx.integrations.github(ws),
      allowRemote: ctx.config.KEELSON_ALLOW_REMOTE === '1',
      notify: async (ws, n) => {
        await ctx.integrations.notify(ws, n);
      },
      onFinish: (run) => migrationRunFinished(ctx, run),
    },
    registry,
  );
  return { engine, registry, fakeExecutor: fake };
}

export class PgBossRunner implements WorkflowRunner {
  private started: Promise<void> | undefined;
  constructor(readonly boss: PgBoss) {}
  private start() {
    this.started ??= this.boss.start().then(async () => {
      await this.boss.createQueue(RUN_QUEUE).catch(() => {});
    });
    return this.started;
  }
  async enqueue(runId: string): Promise<void> {
    await this.start();
    await this.boss.send(RUN_QUEUE, { runId }, { singletonKey: runId });
  }
  async stop() {
    if (this.started) await this.boss.stop({ graceful: true });
  }
}

export function createRunner(
  ctx: { config: AppContext['config'] },
  engine: Engine,
): WorkflowRunner {
  if (process.env.KEELSON_RUNNER === 'inline' || ctx.config.NODE_ENV === 'test') {
    return new InlineRunner((id) => engine.executeRun(id));
  }
  return new PgBossRunner(new PgBoss(ctx.config.DATABASE_URL));
}

/** Keeps the migration's status in step with its cutover and rollback runs, and tells the team. */
async function migrationRunFinished(
  ctx: Omit<AppContext, 'engine' | 'runner' | 'registry'>,
  run: typeof runs.$inferSelect,
) {
  if (!run.migrationId || !run.workflow || !['cutover', 'rollback'].includes(run.workflow)) return;
  const [m] = await ctx.db.select().from(migrations).where(eq(migrations.id, run.migrationId));
  if (!m) return;
  const ok = run.state === 'succeeded';
  const status =
    run.workflow === 'cutover' ? (ok ? 'healthy' : 'blocked') : ok ? 'attention' : 'blocked';
  await ctx.db
    .update(migrations)
    .set({ status, ...(ok && run.workflow === 'cutover' ? { stage: 'monitor' } : {}) })
    .where(eq(migrations.id, m.id));
  if (run.state === 'cancelled') return;
  await ctx.integrations.notify(run.workspaceId, {
    event: run.workflow === 'cutover' ? 'cutover.finished' : 'cutover.rolled_back',
    title:
      run.workflow === 'cutover'
        ? `Cutover ${ok ? 'finished' : 'failed'}: ${m.name}`
        : `Rollback ${ok ? 'finished' : 'failed'}: ${m.name}`,
    body: ok
      ? run.workflow === 'cutover'
        ? 'Traffic is on the new server. Run Monitor, then sign off when the owner agrees.'
        : 'Traffic is back on the old server. Check the rollback run for new writes to reconcile.'
      : `${run.error ?? 'A step failed.'} Open the run for details.`,
    link: `/runs/${run.id}`,
    severity: ok ? 'info' : 'critical',
  });
}
