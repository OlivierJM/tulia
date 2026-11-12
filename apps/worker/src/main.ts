/**
 * Keelson worker. Phase 0: a placeholder that stays alive and logs. Later phases run pg-boss jobs:
 * runs, operations and scheduled fleet checks.
 */
import pino from 'pino';

const log = pino({ name: 'worker', level: process.env.KEELSON_LOG_LEVEL ?? 'info' });
log.info('worker started');

const keepAlive = setInterval(() => {}, 60_000);
const stop = () => {
  clearInterval(keepAlive);
  log.info('worker stopped');
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
