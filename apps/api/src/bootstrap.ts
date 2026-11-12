/**
 * Builds the application context: keys (generated on first boot), database, migrations, and the
 * one-time setup URL printed to the logs while no owner exists.
 */

import { createDb, createPool, runMigrations, workspaces } from '@keelson/db';
import { loadOrCreateInstanceKeys, Vault } from '@keelson/db/crypto';
import { seedDemoWorkspace } from '@keelson/db/seed';
import { eq } from 'drizzle-orm';
import { hashPassword } from './auth/passwords';
import type { Config } from './config';
import type { AppContext } from './context';
import { registerDemoExtensions } from './demo/extensions';
import { needsSetup } from './routes/setup';
import { ClaudeAdvisor, FakeAdvisor } from './services/advisor';
import { createEngine, createRunner } from './services/engine';
import { IntegrationProvider } from './services/integrations';
import { issueSetupToken } from './services/setup-token';

export async function bootstrap(config: Config, log: (msg: string) => void): Promise<AppContext> {
  registerDemoExtensions();
  const keys = await loadOrCreateInstanceKeys(
    config.KEELSON_DATA_DIR,
    process.env.KEELSON_MASTER_KEY,
  );
  if (keys.created) log(`Generated instance keys in ${config.KEELSON_DATA_DIR} (mode 600).`);
  const pool = createPool(config.DATABASE_URL);
  await runMigrations(pool);
  const db = createDb(pool);
  const vault = await Vault.create(keys.masterKey);
  const base = {
    config,
    pool,
    db,
    vault,
    sessionSecret: keys.sessionSecret,
    version: process.env.KEELSON_VERSION ?? '0.0.0-dev',
    integrations: new IntegrationProvider(db, vault, config.KEELSON_FAKE_INTEGRATIONS === '1', {
      url: config.KEELSON_SMTP_URL,
      from: config.KEELSON_SMTP_FROM,
    }),
  };
  const { engine, registry, fakeExecutor } = createEngine(base);
  const ctx: AppContext = {
    ...base,
    engine,
    registry,
    runner: createRunner(base, engine),
    fakeExecutor,
    advisor:
      config.KEELSON_AI_ADVISOR === '1'
        ? config.KEELSON_FAKE_INTEGRATIONS === '1'
          ? new FakeAdvisor()
          : new ClaudeAdvisor()
        : null,
  };
  return ctx;
}

export async function announceSetup(ctx: AppContext, log: (msg: string) => void): Promise<void> {
  if (!(await needsSetup(ctx))) return;
  const token = await issueSetupToken(ctx.config.KEELSON_DATA_DIR, process.env.KEELSON_SETUP_TOKEN);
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

export const DEMO_EMAIL = 'demo@keelson.local';

/**
 * KEELSON_DEMO=1: on an empty instance, create the demo workspace with a demo owner so evaluators can
 * sign in straight away. On an instance that already has users, the demo is created from the wizard.
 */
export async function ensureDemo(ctx: AppContext, log: (msg: string) => void): Promise<void> {
  if (ctx.config.KEELSON_DEMO !== '1') return;
  const [existing] = await ctx.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.isDemo, true))
    .limit(1);
  if (existing) return;
  if (!(await needsSetup(ctx))) {
    log(
      'KEELSON_DEMO=1: this instance already has users; create demo data from Settings → Workspace instead.',
    );
    return;
  }
  const password = process.env.KEELSON_DEMO_PASSWORD ?? 'keelson-demo-password';
  await seedDemoWorkspace(ctx.db, ctx.vault, {
    owner: { email: DEMO_EMAIL, name: 'Demo Owner', passwordHash: await hashPassword(password) },
  });
  log(
    `Demo workspace created. Sign in as ${DEMO_EMAIL} (password from KEELSON_DEMO_PASSWORD, default "keelson-demo-password").`,
  );
}
