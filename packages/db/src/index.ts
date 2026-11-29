import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema';

export * from './schema';
export { schema };
export type Db = NodePgDatabase<typeof schema>;

export function createPool(connectionString: string, max = 10): pg.Pool {
  const pool = new pg.Pool({ connectionString, max });
  // Postgres closing an idle connection (a restart, a test container stopping) is emitted here, and
  // without a listener it would end the process. The pool drops the connection; the next query opens
  // another, or fails with its own error.
  pool.on('error', (err) => console.error(`Postgres closed an idle connection: ${err.message}`));
  return pool;
}

export function createDb(pool: pg.Pool): Db {
  return drizzle(pool, { schema, casing: 'snake_case' });
}

/** Locates the SQL migrations: next to the bundle in the image, or in the package in development. */
export function migrationsFolder(): string {
  const candidates = [
    process.env.TULIA_MIGRATIONS_DIR,
    resolve(import.meta.dirname, 'migrations'),
    resolve(import.meta.dirname, '../migrations'),
  ].filter((p): p is string => Boolean(p));
  for (const dir of candidates) {
    try {
      readFileSync(join(dir, 'meta/_journal.json'));
      return dir;
    } catch {
      /* try the next one */
    }
  }
  throw new Error(`Database migrations not found (looked in ${candidates.join(', ')})`);
}

const MIGRATION_LOCK = 7_340_211_001;

/**
 * Applies pending migrations inside a transaction, holding a Postgres advisory lock so that several
 * processes starting at once (API, worker, CLI) never race (Part C.1).
 */
export async function runMigrations(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await migrate(drizzle(client, { casing: 'snake_case' }), {
      migrationsFolder: migrationsFolder(),
    });
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => {});
    client.release();
  }
}

/** Number of migrations in the folder vs applied; used by /readyz and `tulia doctor`. */
export async function migrationStatus(
  pool: pg.Pool,
): Promise<{ applied: number; available: number }> {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder(), 'meta/_journal.json'), 'utf8'),
  ) as {
    entries: unknown[];
  };
  try {
    const res = await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations');
    return { applied: res.rows[0]?.n ?? 0, available: journal.entries.length };
  } catch {
    return { applied: 0, available: journal.entries.length };
  }
}
