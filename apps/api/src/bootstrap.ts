/**
 * Builds the application context: keys (generated on first boot), database, migrations, and the
 * one-time setup URL printed to the logs while no owner exists.
 */
import { createDb, createPool, runMigrations } from '@keelson/db';
import { loadOrCreateInstanceKeys, Vault } from '@keelson/db/crypto';
import type { Config } from './config';
import type { AppContext } from './context';
import { needsSetup } from './routes/setup';
import { issueSetupToken } from './services/setup-token';

export async function bootstrap(config: Config, log: (msg: string) => void): Promise<AppContext> {
  const keys = await loadOrCreateInstanceKeys(
    config.KEELSON_DATA_DIR,
    process.env.KEELSON_MASTER_KEY,
  );
  if (keys.created) log(`Generated instance keys in ${config.KEELSON_DATA_DIR} (mode 600).`);
  const pool = createPool(config.DATABASE_URL);
  await runMigrations(pool);
  const ctx: AppContext = {
    config,
    pool,
    db: createDb(pool),
    vault: await Vault.create(keys.masterKey),
    sessionSecret: keys.sessionSecret,
    version: process.env.KEELSON_VERSION ?? '0.0.0-dev',
  };
  return ctx;
}

export async function announceSetup(ctx: AppContext, log: (msg: string) => void): Promise<void> {
  if (!(await needsSetup(ctx))) return;
  const token = await issueSetupToken(ctx.config.KEELSON_DATA_DIR);
  const base = ctx.config.KEELSON_PUBLIC_URL ?? `http://localhost:${ctx.config.PORT}`;
  log(
    [
      '',
      '──────────────────────────────────────────────────────────────',
      ' Keelson is ready for first-run setup. Open this link once:',
      ` ${base.replace(/\/$/, '')}/setup?token=${token}`,
      '──────────────────────────────────────────────────────────────',
      '',
    ].join('\n'),
  );
}
