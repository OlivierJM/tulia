/**
 * The Tulia worker: consumes `run.execute` jobs from pg-boss, resumes runs interrupted by a
 * restart, and (from Phase 3) runs scheduled fleet checks.
 */
import { PgBoss } from 'pg-boss';
import pino from 'pino';
import { bootstrap } from './bootstrap';
import { loadConfig } from './config';
import type { AppContext } from './context';
import { startMemoryLog } from './process-limits';
import { RUN_QUEUE } from './services/engine';
import { runFleetPolicyCheck } from './services/fleet-check';

export type ScheduledJob = {
  name: string;
  cron: string;
  handler: (ctx: AppContext) => Promise<void>;
};
/** Registered by later phases (daily PHP policy check). */
export const scheduledJobs: ScheduledJob[] = [
  {
    name: 'fleet.php-policy',
    cron: '15 6 * * *',
    handler: async (ctx) => void (await runFleetPolicyCheck(ctx)),
  },
];

export async function runWorker(): Promise<void> {
  const log = pino({ name: 'worker', level: process.env.TULIA_LOG_LEVEL ?? 'info' });
  const config = loadConfig();
  const ctx = await bootstrap(config, (m) => log.info(m));
  const boss = new PgBoss(config.DATABASE_URL);
  boss.on('error', (err) => log.error({ err }, 'pg-boss error'));
  await boss.start();
  await boss.createQueue(RUN_QUEUE).catch(() => {});

  await boss.work<{ runId: string }>(RUN_QUEUE, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    log.info({ runId: job.data.runId }, 'executing run');
    const state = await ctx.engine.executeRun(job.data.runId);
    log.info({ runId: job.data.runId, state }, 'run finished');
  });

  for (const j of scheduledJobs) {
    await boss.createQueue(j.name).catch(() => {});
    await boss.schedule(j.name, j.cron, {}, { tz: 'UTC' });
    await boss.work(j.name, async () => {
      await j.handler(ctx);
    });
  }

  // Resume runs that were running or queued when the worker stopped (Part E.7).
  for (const runId of await ctx.engine.resumable()) {
    await boss.send(RUN_QUEUE, { runId }, { singletonKey: runId });
    log.info({ runId }, 'resuming run');
  }
  log.info('worker started');
  startMemoryLog('worker', (fields) => log.info(fields));

  const stop = async () => {
    log.info('worker stopping');
    await boss.stop({ graceful: true, timeout: 20_000 });
    await ctx.pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}
