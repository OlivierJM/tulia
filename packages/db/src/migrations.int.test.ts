import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditEvents, migrationStatus, runMigrations, workspaces } from './index';
import { startTestDatabase, type TestDatabase } from './testing';

let t: TestDatabase;
beforeAll(async () => {
  t = await startTestDatabase();
});
afterAll(async () => {
  await t?.stop();
});

describe('migrations', () => {
  it('apply cleanly and are idempotent under concurrent runners', async () => {
    await Promise.all([runMigrations(t.pool), runMigrations(t.pool), runMigrations(t.pool)]);
    const status = await migrationStatus(t.pool);
    expect(status.applied).toBe(status.available);
  });

  it('keep audit events append-only', async () => {
    const [ws] = await t.db.insert(workspaces).values({ name: 'A', slug: 'a' }).returning();
    const [ev] = await t.db
      .insert(auditEvents)
      .values({ workspaceId: ws!.id, actorLabel: 'test', action: 'test.created' })
      .returning();
    const failure = async (p: Promise<unknown>) =>
      p.then(
        () => 'no error',
        (e: Error & { cause?: Error }) => e.cause?.message ?? e.message,
      );
    expect(
      await failure(t.db.execute(sql`UPDATE audit_events SET action = 'x' WHERE id = ${ev!.id}`)),
    ).toMatch(/append-only/);
    expect(await failure(t.db.execute(sql`DELETE FROM audit_events WHERE id = ${ev!.id}`))).toMatch(
      /append-only/,
    );
  });
});
