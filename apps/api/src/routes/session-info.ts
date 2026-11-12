import { memberships, users, workspaces } from '@keelson/db';
import { permissions as allPermissions, can, type SessionInfo } from '@keelson/shared';
import { asc, eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { unauthorized } from '../errors';

export async function buildSessionInfo(
  ctx: AppContext,
  userId: string,
  workspaceId: string,
  csrfToken: string,
): Promise<SessionInfo> {
  const [user] = await ctx.db.select().from(users).where(eq(users.id, userId));
  const rows = await ctx.db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      isDemo: workspaces.isDemo,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(eq(memberships.userId, userId))
    .orderBy(asc(memberships.createdAt));
  const current = rows.find((r) => r.id === workspaceId);
  if (!user || !current) throw unauthorized();
  return {
    user: { id: user.id, name: user.name, email: user.email, totpEnabled: user.totpEnabled },
    workspace: { id: current.id, name: current.name, slug: current.slug, isDemo: current.isDemo },
    workspaces: rows.map((r) => ({ id: r.id, name: r.name, role: r.role })),
    role: current.role,
    csrfToken,
    permissions: allPermissions.filter((p) => can(current.role, p)),
  };
}
