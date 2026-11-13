/**
 * Builds the application context: keys (generated on first boot), database, migrations, and the
 * one-time setup URL printed to the logs while no owner exists.
 */

import { createDb, createPool, runMigrations, workspaces } from '@tulia/db';
import { loadOrCreateInstanceKeys, Vault } from '@tulia/db/crypto';
import { seedDemoWorkspace } from '@tulia/db/seed';
import { eq } from 'drizzle-orm';
import { hashPassword } from './auth/passwords';
import type { Config } from './config';
import type { AppContext } from './context';
import { registerDemoExtensions } from './demo/extensions';
import { needsSetup } from './routes/setup';
import { FakeAdvisor, OpenRouterAdvisor } from './services/advisor';
import { createEngine, createRunner } from './services/engine';
import { IntegrationProvider } from './services/integrations';
import { issueSetupToken } from './services/setup-token';

export async function bootstrap(config: Config, log: (msg: string) => void): Promise<AppContext> {
  registerDemoExtensions();
  const keys = await loadOrCreateInstanceKeys(config.TULIA_DATA_DIR, process.env.TULIA_MASTER_KEY);
  if (keys.created) log(`Generated instance keys in ${config.TULIA_DATA_DIR} (mode 600).`);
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
    version: process.env.TULIA_VERSION ?? '0.0.0-dev',
    integrations: new IntegrationProvider(db, vault, config.TULIA_FAKE_INTEGRATIONS === '1', {
      url: config.TULIA_SMTP_URL,
      from: config.TULIA_SMTP_FROM,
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
      config.TULIA_AI_ADVISOR === '1'
        ? config.TULIA_FAKE_INTEGRATIONS === '1'
          ? new FakeAdvisor()
          : new OpenRouterAdvisor({
              apiKey: config.OPENROUTER_API_KEY || undefined,
              model: config.TULIA_AI_MODEL,
            })
        : null,
  };
  return ctx;
}

export async function announceSetup(ctx: AppContext, log: (msg: string) => void): Promise<void> {
  if (!(await needsSetup(ctx))) return;
  const token = await issueSetupToken(ctx.config.TULIA_DATA_DIR, process.env.TULIA_SETUP_TOKEN);
  const base = ctx.config.TULIA_PUBLIC_URL ?? `http://localhost:${ctx.config.PORT}`;
  log(
    [
      '',
      '──────────────────────────────────────────────────────────────',
      ' Tulia is ready for first-run setup. Open this link once:',
      ` ${base.replace(/\/$/, '')}/setup?token=${token}`,
      '──────────────────────────────────────────────────────────────',
      '',
    ].join('\n'),
  );
}

export const DEMO_EMAIL = 'demo@tulia.local';

/**
 * TULIA_DEMO=1: on an empty instance, create the demo workspace with a demo owner so evaluators can
 * sign in straight away. On an instance that already has users, the demo is created from the wizard.
 */
export async function ensureDemo(ctx: AppContext, log: (msg: string) => void): Promise<void> {
  if (ctx.config.TULIA_DEMO !== '1') return;
  const [existing] = await ctx.db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.isDemo, true))
    .limit(1);
  if (existing) return;
  if (!(await needsSetup(ctx))) {
    log(
      'TULIA_DEMO=1: this instance already has users; create demo data from Settings → Workspace instead.',
    );
    return;
  }
  const password = process.env.TULIA_DEMO_PASSWORD ?? 'tulia-demo-password';
  await seedDemoWorkspace(ctx.db, ctx.vault, {
    owner: { email: DEMO_EMAIL, name: 'Demo Owner', passwordHash: await hashPassword(password) },
  });
  log(
    `Demo workspace created. Sign in as ${DEMO_EMAIL} (password from TULIA_DEMO_PASSWORD, default "tulia-demo-password").`,
  );
}
