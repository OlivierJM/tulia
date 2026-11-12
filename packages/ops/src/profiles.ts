/**
 * Server profiles: validation (schema + PHP policy) and versioning. Editing a profile creates a new
 * version; plans reference the exact version they were generated from.
 */
import { evaluatePhpVersion } from '@keelson/analyzers';
import { type Db, serverProfiles } from '@keelson/db';
import { type ServerProfileSpec, serverProfileSpecSchema } from '@keelson/shared';
import { and, desc, eq, max } from 'drizzle-orm';
import { parse as parseYaml } from 'yaml';
import { phpPolicy } from './catalog/policy';
import { readPolicy } from './policies';

export interface ProfileIssue {
  path: string;
  message: string;
}

export function validateProfile(
  raw: unknown,
): { ok: true; spec: ServerProfileSpec } | { ok: false; issues: ProfileIssue[] } {
  const parsed = serverProfileSpecSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }
  // The profile names a branch; the policy must allow it (the patch level is checked after install).
  const policy = phpPolicy();
  const branch = policy.allowedBranches.find((b) => b.branch === parsed.data.runtime.phpVersion);
  if (!branch) {
    const v = evaluatePhpVersion(`${parsed.data.runtime.phpVersion}.0`, policy);
    return { ok: false, issues: [{ path: 'runtime.phpVersion', message: v.reason }] };
  }
  return { ok: true, spec: parsed.data };
}

export function profileTemplate(name: string): unknown {
  return parseYaml(readPolicy(`profiles/${name}.yaml`));
}

export async function saveProfileVersion(
  db: Db,
  workspaceId: string,
  spec: ServerProfileSpec,
  createdBy: string | null,
) {
  const [cur] = await db
    .select({ v: max(serverProfiles.version) })
    .from(serverProfiles)
    .where(and(eq(serverProfiles.workspaceId, workspaceId), eq(serverProfiles.name, spec.name)));
  const [row] = await db
    .insert(serverProfiles)
    .values({
      workspaceId,
      name: spec.name,
      version: (cur?.v ?? 0) + 1,
      spec: spec as unknown as Record<string, unknown>,
      createdBy,
    })
    .returning();
  return row!;
}

export async function latestProfiles(db: Db, workspaceId: string) {
  const rows = await db
    .select()
    .from(serverProfiles)
    .where(eq(serverProfiles.workspaceId, workspaceId))
    .orderBy(desc(serverProfiles.version));
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.name)) return false;
    seen.add(r.name);
    return true;
  });
}
