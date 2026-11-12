import { memberships, sessions, users } from '@keelson/db';
import { createMemberSchema, idParam, memberSchema, updateMemberSchema } from '@keelson/shared';
import { and, asc, count, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { hashPassword } from '../auth/passwords';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { badRequest, conflict, notFound } from '../errors';
import { audit } from '../services/audit';

async function ownerCount(ctx: AppContext, workspaceId: string) {
  const [r] = await ctx.db
    .select({ n: count() })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'owner')));
  return r?.n ?? 0;
}

export const memberRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get(
      '/members',
      {
        schema: {
          tags: ['members'],
          response: { 200: z.object({ items: z.array(memberSchema) }) },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const rows = await ctx.db
          .select({ m: memberships, u: users })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(memberships.workspaceId, auth.workspaceId))
          .orderBy(asc(users.name));
        return {
          items: rows.map(({ m, u }) => ({
            id: m.id,
            userId: u.id,
            name: u.name,
            email: u.email,
            role: m.role,
            totpEnabled: u.totpEnabled,
            lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
          })),
        };
      },
    );

    // Adds a member with an initial password the admin shares out of band (no email invites in v1).
    app.post(
      '/members',
      { schema: { tags: ['members'], body: createMemberSchema, response: { 201: memberSchema } } },
      async (req, reply) => {
        const auth = requirePermission(req, 'members.manage');
        const email = req.body.email.toLowerCase();
        let [user] = await ctx.db.select().from(users).where(eq(users.email, email));
        if (!user) {
          [user] = await ctx.db
            .insert(users)
            .values({
              email,
              name: req.body.name,
              passwordHash: await hashPassword(req.body.password),
            })
            .returning();
        }
        const [existing] = await ctx.db
          .select()
          .from(memberships)
          .where(
            and(eq(memberships.workspaceId, auth.workspaceId), eq(memberships.userId, user!.id)),
          );
        if (existing) throw conflict(`${email} is already a member.`);
        const [m] = await ctx.db
          .insert(memberships)
          .values({ workspaceId: auth.workspaceId, userId: user!.id, role: req.body.role })
          .returning();
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'member.added',
          { type: 'user', id: user!.id },
          {
            email,
            role: req.body.role,
          },
        );
        reply.code(201);
        return {
          id: m!.id,
          userId: user!.id,
          name: user!.name,
          email: user!.email,
          role: m!.role,
          totpEnabled: user!.totpEnabled,
          lastLoginAt: user!.lastLoginAt?.toISOString() ?? null,
        };
      },
    );

    app.patch(
      '/members/:id',
      { schema: { tags: ['members'], params: idParam, body: updateMemberSchema } },
      async (req, reply) => {
        const auth = requirePermission(req, 'members.manage');
        const [m] = await ctx.db
          .select()
          .from(memberships)
          .where(
            and(eq(memberships.id, req.params.id), eq(memberships.workspaceId, auth.workspaceId)),
          );
        if (!m) throw notFound('Member');
        if (
          m.role === 'owner' &&
          req.body.role !== 'owner' &&
          (await ownerCount(ctx, auth.workspaceId)) <= 1
        ) {
          throw badRequest(
            'A workspace needs at least one owner. Make someone else an owner first.',
          );
        }
        await ctx.db
          .update(memberships)
          .set({ role: req.body.role })
          .where(eq(memberships.id, m.id));
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'member.role_changed',
          { type: 'user', id: m.userId },
          {
            from: m.role,
            to: req.body.role,
          },
        );
        return reply.code(204).send();
      },
    );

    app.delete(
      '/members/:id',
      { schema: { tags: ['members'], params: idParam } },
      async (req, reply) => {
        const auth = requirePermission(req, 'members.manage');
        const [m] = await ctx.db
          .select()
          .from(memberships)
          .where(
            and(eq(memberships.id, req.params.id), eq(memberships.workspaceId, auth.workspaceId)),
          );
        if (!m) throw notFound('Member');
        if (m.role === 'owner' && (await ownerCount(ctx, auth.workspaceId)) <= 1) {
          throw badRequest('You cannot remove the last owner.');
        }
        await ctx.db.delete(memberships).where(eq(memberships.id, m.id));
        await ctx.db
          .delete(sessions)
          .where(and(eq(sessions.userId, m.userId), eq(sessions.workspaceId, auth.workspaceId)));
        await audit(ctx.db, auth.workspaceId, actorOf(req), 'member.removed', {
          type: 'user',
          id: m.userId,
        });
        return reply.code(204).send();
      },
    );
  }) satisfies FastifyPluginAsyncZod;
