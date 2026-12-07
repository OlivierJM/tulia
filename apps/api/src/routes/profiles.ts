import { serverProfiles } from '@tulia/db';
import { latestProfiles, profileTemplate, saveProfileVersion, validateProfile } from '@tulia/ops';
import { idParam } from '@tulia/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { ApiError, conflict, notFound } from '../errors';
import { audit } from '../services/audit';

const serialize = (p: typeof serverProfiles.$inferSelect) => ({
  id: p.id,
  name: p.name,
  version: p.version,
  spec: p.spec,
  createdAt: p.createdAt.toISOString(),
});

export const profileRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get('/profiles', { schema: { tags: ['profiles'] } }, async (req) => {
      const auth = requirePermission(req, 'read');
      return { items: (await latestProfiles(ctx.db, auth.workspaceId)).map(serialize) };
    });

    app.get('/profiles/:id', { schema: { tags: ['profiles'], params: idParam } }, async (req) => {
      const auth = requirePermission(req, 'read');
      const [p] = await ctx.db
        .select()
        .from(serverProfiles)
        .where(
          and(
            eq(serverProfiles.id, req.params.id),
            eq(serverProfiles.workspaceId, auth.workspaceId),
          ),
        );
      if (!p) throw notFound('Profile');
      const versions = await ctx.db
        .select({
          id: serverProfiles.id,
          version: serverProfiles.version,
          createdAt: serverProfiles.createdAt,
        })
        .from(serverProfiles)
        .where(
          and(eq(serverProfiles.workspaceId, auth.workspaceId), eq(serverProfiles.name, p.name)),
        )
        .orderBy(desc(serverProfiles.version));
      return {
        ...serialize(p),
        versions: versions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })),
      };
    });

    app.get(
      '/profile-templates/:name',
      {
        schema: {
          tags: ['profiles'],
          params: z.object({ name: z.enum(['sekela-staging', 'sekela-production']) }),
        },
      },
      async (req) => {
        requirePermission(req, 'read');
        return { spec: profileTemplate(req.params.name) };
      },
    );

    app.post(
      '/profiles/validate',
      { schema: { tags: ['profiles'], body: z.object({ spec: z.unknown() }) } },
      async (req) => {
        requirePermission(req, 'read');
        const r = validateProfile(req.body.spec);
        return r.ok ? { ok: true, issues: [] } : { ok: false, issues: r.issues };
      },
    );

    const save = async (
      req: Parameters<typeof requirePermission>[0],
      spec: unknown,
      mustExist: boolean,
    ) => {
      const auth = requirePermission(req, 'migrations.write');
      const r = validateProfile(spec);
      if (!r.ok) throw new ApiError(400, 'invalid_profile', 'The profile is not valid.', r.issues);
      const existing = (await latestProfiles(ctx.db, auth.workspaceId)).find(
        (p) => p.name === r.spec.name,
      );
      if (mustExist && !existing) throw notFound('Profile');
      if (!mustExist && existing)
        throw conflict(`A profile named ${r.spec.name} exists. Edit it to create a new version.`);
      const row = await saveProfileVersion(ctx.db, auth.workspaceId, r.spec, auth.userId);
      await audit(
        ctx.db,
        auth.workspaceId,
        actorOf(req),
        mustExist ? 'profile.versioned' : 'profile.created',
        { type: 'profile', id: row.id },
        { name: row.name, version: row.version },
      );
      return serialize(row);
    };

    app.post(
      '/profiles',
      { schema: { tags: ['profiles'], body: z.object({ spec: z.unknown() }) } },
      async (req, reply) => {
        reply.code(201);
        return save(req, req.body.spec, false);
      },
    );

    app.put(
      '/profiles/:name',
      {
        schema: {
          tags: ['profiles'],
          params: z.object({ name: z.string() }),
          body: z.object({ spec: z.unknown() }),
        },
      },
      async (req) => {
        if ((req.body.spec as { name?: string })?.name !== req.params.name)
          throw new ApiError(
            400,
            'name_mismatch',
            'The profile name cannot change. Create a new profile instead.',
          );
        return save(req, req.body.spec, true);
      },
    );
  }) satisfies FastifyPluginAsyncZod;
