import type { Db } from '@keelson/db';
import type { Vault } from '@keelson/db/crypto';
import type { AnyOperation, Engine, FakeExecutor, WorkflowRunner } from '@keelson/ops';
import type pg from 'pg';
import type { Config } from './config';
import type { Advisor } from './services/advisor';
import type { IntegrationProvider } from './services/integrations';

/** Everything a route or service needs, built once at startup and passed explicitly. */
export interface AppContext {
  config: Config;
  pool: pg.Pool;
  db: Db;
  vault: Vault;
  sessionSecret: string;
  version: string;
  integrations: IntegrationProvider;
  engine: Engine;
  registry: Map<string, AnyOperation>;
  runner: WorkflowRunner;
  /** The simulated executor (fake mode); tests read its state. */
  fakeExecutor?: FakeExecutor;
  /** The optional AI advisor (KEELSON_AI_ADVISOR=1); null when the instance has it off. */
  advisor?: Advisor | null;
}
