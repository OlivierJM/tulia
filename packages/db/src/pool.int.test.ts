import { expect, it } from 'vitest';
import { createPool } from './index';
import { startTestDatabase } from './testing';

it('survives Postgres closing its idle connections', async () => {
  const t = await startTestDatabase();
  const pool = createPool(t.url, 1);
  try {
    const { rows } = await pool.query('SELECT pg_backend_pid() AS pid');
    const removed = new Promise((resolve) => pool.once('remove', resolve));
    await t.pool.query('SELECT pg_terminate_backend($1)', [rows[0].pid]);
    await removed;
    expect((await pool.query('SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
  } finally {
    await pool.end();
    await t.stop();
  }
});
