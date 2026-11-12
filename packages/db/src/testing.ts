/**
 * Test helper: a throwaway Postgres 17 (Testcontainers) with migrations applied.
 * Used by integration tests only.
 */
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type pg from 'pg';
import { createDb, createPool, type Db, runMigrations } from './index';

export interface TestDatabase {
  container: StartedPostgreSqlContainer;
  pool: pg.Pool;
  db: Db;
  url: string;
  stop: () => Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const url = container.getConnectionUri();
  const pool = createPool(url, 5);
  await runMigrations(pool);
  return {
    container,
    pool,
    db: createDb(pool),
    url,
    stop: async () => {
      await pool.end();
      await container.stop();
    },
  };
}
