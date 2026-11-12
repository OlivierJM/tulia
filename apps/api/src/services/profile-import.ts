/** `keelson profile-import`: adds a server profile (or a new version of one) from a YAML file. */
import { workspaces } from '@keelson/db';
import { latestProfiles, saveProfileVersion, validateProfile } from '@keelson/ops';
import { eq } from 'drizzle-orm';
import { parse } from 'yaml';
import type { AppContext } from '../context';
import { audit } from './audit';

export async function importProfile(
  ctx: AppContext,
  workspaceSlug: string,
  yamlText: string,
): Promise<{ name: string; version: number; issues?: { path: string; message: string }[] }> {
  const [ws] = await ctx.db.select().from(workspaces).where(eq(workspaces.slug, workspaceSlug));
  if (!ws) throw new Error(`No workspace with the slug "${workspaceSlug}".`);
  const r = validateProfile(parse(yamlText));
  if (!r.ok) return { name: '', version: 0, issues: r.issues };
  const existed = (await latestProfiles(ctx.db, ws.id)).some((p) => p.name === r.spec.name);
  const row = await saveProfileVersion(ctx.db, ws.id, r.spec, null);
  await audit(
    ctx.db,
    ws.id,
    { id: null, label: 'cli' },
    existed ? 'profile.versioned' : 'profile.created',
    { type: 'profile', id: row.id },
    { name: row.name, version: row.version, via: 'cli' },
  );
  return { name: row.name, version: row.version };
}
