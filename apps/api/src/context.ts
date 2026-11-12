import type { Db } from '@keelson/db';
import type { Vault } from '@keelson/db/crypto';
import type { AnyOperation, Engine, WorkflowRunner } from '@keelson/ops';
import type pg from 'pg';
import type { Config } from './config';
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
}
