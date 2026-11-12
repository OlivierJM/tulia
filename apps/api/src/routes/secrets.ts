import { secrets } from '@keelson/db';
import { idParam, secretMetaSchema, upsertSecretSchema } from '@keelson/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { notFound } from '../errors';
import { audit } from '../services/audit';

const meta = (s: typeof secrets.$inferSelect) => ({
  id: s.id,
  name: s.name,
  description: s.description,
  version: s.version,
  updatedAt: s.updatedAt.toISOString(),
});

/** Secrets: names and versions only. Values go in, never out (Part B.3 #2). */
export const secretRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get(
      '/secrets',
      {
        schema: {
          tags: ['secrets'],
          response: { 200: z.object({ items: z.array(secretMetaSchema) }) },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const rows = await ctx.db
          .select()
          .from(secrets)
          .where(eq(secrets.workspaceId, auth.workspaceId))
          .orderBy(asc(secrets.name));
        return { items: rows.map(meta) };
      },
    );

    app.put(
      '/secrets',
      {
        schema: {
          tags: ['secrets'],
          body: upsertSecretSchema,
          response: { 200: secretMetaSchema },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'secrets.manage');
        const valueEnc = await ctx.vault.encrypt(req.body.value);
        const [existing] = await ctx.db
          .select()
          .from(secrets)
          .where(and(eq(secrets.workspaceId, auth.workspaceId), eq(secrets.name, req.body.name)));
        const [row] = existing
          ? await ctx.db
              .update(secrets)
              .set({
                valueEnc,
                version: existing.version + 1,
                description: req.body.description ?? existing.description,
              })
              .where(eq(secrets.id, existing.id))
              .returning()
          : await ctx.db
              .insert(secrets)
              .values({
                workspaceId: auth.workspaceId,
                name: req.body.name,
                description: req.body.description ?? null,
                valueEnc,
              })
              .returning();
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          existing ? 'secret.rotated' : 'secret.created',
          {
            type: 'secret',
            id: row!.id,
          },
          { name: row!.name, version: row!.version },
        );
        return meta(row!);
      },
    );

    app.delete(
      '/secrets/:id',
      { schema: { tags: ['secrets'], params: idParam } },
      async (req, reply) => {
        const auth = requirePermission(req, 'secrets.manage');
        const [row] = await ctx.db
          .select()
          .from(secrets)
          .where(and(eq(secrets.id, req.params.id), eq(secrets.workspaceId, auth.workspaceId)));
        if (!row) throw notFound('Secret');
        await ctx.db.delete(secrets).where(eq(secrets.id, row.id));
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'secret.deleted',
          { type: 'secret', id: row.id },
          {
            name: row.name,
          },
        );
        return reply.code(204).send();
      },
    );
  }) satisfies FastifyPluginAsyncZod;
