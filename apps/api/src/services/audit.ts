import { auditEvents, type Db } from '@keelson/db';

export interface Actor {
  id: string | null;
  label: string;
  ip?: string | null;
}

export const systemActor: Actor = { id: null, label: 'system' };

/**
 * Writes one append-only audit event. Metadata must never contain secret values; callers pass key
 * names and hashes only.
 */
export async function audit(
  db: Db,
  workspaceId: string | null,
  actor: Actor,
  action: string,
  target?: { type: string; id: string } | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await db.insert(auditEvents).values({
    workspaceId,
    actorId: actor.id,
    actorLabel: actor.label,
    action,
    targetType: target?.type ?? null,
    targetId: target?.id ?? null,
    metadata,
    ip: actor.ip ?? null,
  });
}
