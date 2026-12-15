import { buildApp } from './app';
import { announceSetup, bootstrap, ensureDemo } from './bootstrap';
import { loadConfig } from './config';
import { startMemoryLog } from './process-limits';

const config = loadConfig();
const ctx = await bootstrap(config, (m) => console.log(m));
await ensureDemo(ctx, (m) => console.log(m));
const app = await buildApp(ctx);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await ctx.pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: config.PORT, host: config.HOST });
await announceSetup(ctx, (m) => console.log(m));
startMemoryLog('api');
