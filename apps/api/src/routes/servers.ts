import { findings, servers, sshKeys } from '@keelson/db';
import {
  createServerSchema,
  idParam,
  serverSchema,
  statuses,
  updateServerSchema,
} from '@keelson/shared';
import { and, asc, count, eq, ilike, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { badRequest, conflict, notFound } from '../errors';
import { audit } from '../services/audit';
import { serializeServer } from '../services/serialize';

export async function getServer(ctx: AppContext, workspaceId: string, id: string) {
  const [row] = await ctx.db
    .select()
    .from(servers)
    .where(and(eq(servers.id, id), eq(servers.workspaceId, workspaceId)));
  if (!row) throw notFound('Server');
  return row;
}

async function openFindingCounts(ctx: AppContext, workspaceId: string) {
  const rows = await ctx.db
    .select({ serverId: findings.serverId, n: count() })
    .from(findings)
    .where(and(eq(findings.workspaceId, workspaceId), eq(findings.status, 'open')))
    .groupBy(findings.serverId);
  return new Map(rows.map((r) => [r.serverId, r.n]));
}

export const serverRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get(
      '/servers',
      {
        schema: {
          tags: ['servers'],
          querystring: z.object({
            q: z.string().optional(),
            status: z.enum(statuses).optional(),
            tag: z.string().optional(),
          }),
          response: { 200: z.object({ items: z.array(serverSchema) }) },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const { q, status, tag } = req.query;
        const where = [eq(servers.workspaceId, auth.workspaceId)];
        if (q) {
          const like = `%${q}%`;
          where.push(
            or(ilike(servers.name, like), ilike(servers.host, like), ilike(servers.region, like))!,
          );
        }
        if (status) where.push(eq(servers.status, status));
        if (tag) where.push(sql`${tag} = ANY(${servers.tags})`);
        const rows = await ctx.db
          .select()
          .from(servers)
          .where(and(...where))
          .orderBy(asc(servers.name));
        const counts = await openFindingCounts(ctx, auth.workspaceId);
        return { items: rows.map((r) => serializeServer(r, counts.get(r.id) ?? 0)) };
      },
    );

    app.post(
      '/servers',
      { schema: { tags: ['servers'], body: createServerSchema, response: { 201: serverSchema } } },
      async (req, reply) => {
        const auth = requirePermission(req, 'servers.write');
        const body = req.body;
        if (body.sshKeyId) {
          const [key] = await ctx.db
            .select({ id: sshKeys.id })
            .from(sshKeys)
            .where(and(eq(sshKeys.id, body.sshKeyId), eq(sshKeys.workspaceId, auth.workspaceId)));
          if (!key) throw badRequest('That SSH key does not exist in this workspace.');
        }
        const [existing] = await ctx.db
          .select({ id: servers.id })
          .from(servers)
          .where(and(eq(servers.workspaceId, auth.workspaceId), eq(servers.name, body.name)));
        if (existing) throw conflict(`A server named ${body.name} already exists.`);
        const [row] = await ctx.db
          .insert(servers)
          .values({
            workspaceId: auth.workspaceId,
            name: body.name,
            host: body.host,
            port: body.port,
            sshUser: body.sshUser ?? null,
            sshKeyId: body.sshKeyId ?? null,
            provider: body.provider,
            region: body.region ?? null,
            availabilityZone: body.availabilityZone ?? null,
            instanceName: body.instanceName ?? null,
            blueprint: body.blueprint ?? null,
            bundle: body.bundle ?? null,
            staticIpName: body.staticIpName ?? null,
            publicIp: /^[\d.:]+$/.test(body.host) ? body.host : null,
            tags: body.tags,
          })
          .returning();
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'server.created',
          { type: 'server', id: row!.id },
          {
            name: row!.name,
            host: row!.host,
          },
        );
        reply.code(201);
        return serializeServer(row!);
      },
    );

    app.get(
      '/servers/:id',
      { schema: { tags: ['servers'], params: idParam, response: { 200: serverSchema } } },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const row = await getServer(ctx, auth.workspaceId, req.params.id);
        const counts = await openFindingCounts(ctx, auth.workspaceId);
        return serializeServer(row, counts.get(row.id) ?? 0);
      },
    );

    app.patch(
      '/servers/:id',
      {
        schema: {
          tags: ['servers'],
          params: idParam,
          body: updateServerSchema,
          response: { 200: serverSchema },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'servers.write');
        const before = await getServer(ctx, auth.workspaceId, req.params.id);
        const [row] = await ctx.db
          .update(servers)
          .set(req.body)
          .where(eq(servers.id, before.id))
          .returning();
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'server.updated',
          { type: 'server', id: before.id },
          {
            fields: Object.keys(req.body),
          },
        );
        return serializeServer(row!);
      },
    );

    app.delete(
      '/servers/:id',
      { schema: { tags: ['servers'], params: idParam } },
      async (req, reply) => {
        const auth = requirePermission(req, 'servers.write');
        const row = await getServer(ctx, auth.workspaceId, req.params.id);
        try {
          await ctx.db.delete(servers).where(eq(servers.id, row.id));
        } catch {
          throw conflict('This server is part of a migration. Remove it from the migration first.');
        }
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'server.deleted',
          { type: 'server', id: row.id },
          {
            name: row.name,
          },
        );
        return reply.code(204).send();
      },
    );
  }) satisfies FastifyPluginAsyncZod;
