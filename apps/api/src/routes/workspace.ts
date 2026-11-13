import { findings, servers, workspaces } from '@tulia/db';
import { findingSchema, severities } from '@tulia/shared';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { audit } from '../services/audit';
import { serializeFinding } from '../services/serialize';
import { csvEscape } from './audit';

const workspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  isDemo: z.boolean(),
  settings: z.object({
    remoteAllowlist: z.array(z.string()).default([]),
    approvalTtlHours: z.number().default(72),
    aiAdvisor: z.boolean().default(false),
    aiModel: z.string().optional(),
    notifications: z
      .object({
        emailRecipients: z.array(z.string()).default([]),
        slackChannel: z.string().optional(),
        events: z.array(z.string()).default([]),
      })
      .default({ emailRecipients: [], events: [] }),
  }),
});

const updateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  remoteAllowlist: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9.:-]+$/),
    )
    .max(500)
    .optional(),
  approvalTtlHours: z.number().int().min(1).max(720).optional(),
  aiAdvisor: z.boolean().optional(),
  /** An OpenRouter model slug; empty clears it (use the instance default). */
  aiModel: z
    .string()
    .trim()
    .max(120)
    .regex(/^$|^[A-Za-z0-9._:/-]+$/, 'Use an OpenRouter model name such as openai/gpt-5.')
    .optional(),
  notifications: z
    .object({
      emailRecipients: z.array(z.email()).max(50),
      events: z.array(z.string()),
    })
    .optional(),
});

export const workspaceRoutes = (ctx: AppContext) =>
  (async (app) => {
    const load = async (id: string) => {
      const [ws] = await ctx.db.select().from(workspaces).where(eq(workspaces.id, id));
      return workspaceSchema.parse({ ...ws!, settings: ws!.settings });
    };

    app.get(
      '/workspace',
      { schema: { tags: ['workspace'], response: { 200: workspaceSchema } } },
      async (req) => {
        const auth = requirePermission(req, 'read');
        return load(auth.workspaceId);
      },
    );

    app.patch(
      '/workspace',
      { schema: { tags: ['workspace'], body: updateSchema, response: { 200: workspaceSchema } } },
      async (req) => {
        const auth = requirePermission(req, 'workspace.manage');
        const [ws] = await ctx.db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, auth.workspaceId));
        const { name, ...settings } = req.body;
        const merged = {
          ...ws!.settings,
          ...(settings.remoteAllowlist ? { remoteAllowlist: settings.remoteAllowlist } : {}),
          ...(settings.approvalTtlHours ? { approvalTtlHours: settings.approvalTtlHours } : {}),
          ...(settings.aiAdvisor !== undefined ? { aiAdvisor: settings.aiAdvisor } : {}),
          ...(settings.aiModel !== undefined ? { aiModel: settings.aiModel || undefined } : {}),
          ...(settings.notifications
            ? { notifications: { ...ws!.settings.notifications, ...settings.notifications } }
            : {}),
        };
        await ctx.db
          .update(workspaces)
          .set({ ...(name ? { name } : {}), settings: merged })
          .where(eq(workspaces.id, auth.workspaceId));
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'workspace.updated',
          { type: 'workspace', id: auth.workspaceId },
          {
            fields: Object.keys(req.body),
          },
        );
        return load(auth.workspaceId);
      },
    );

    const findingFilters = z.object({
      serverId: z.uuid().optional(),
      migrationId: z.uuid().optional(),
      severity: z.enum(severities).optional(),
      status: z.string().optional(),
      source: z.string().optional(),
    });
    const order = ['critical', 'high', 'medium', 'low', 'info'];
    const listFindings = async (workspaceId: string, q: z.infer<typeof findingFilters>) => {
      const where: SQL[] = [eq(findings.workspaceId, workspaceId)];
      if (q.serverId) where.push(eq(findings.serverId, q.serverId));
      if (q.migrationId) where.push(eq(findings.migrationId, q.migrationId));
      if (q.severity) where.push(eq(findings.severity, q.severity));
      if (q.status) where.push(eq(findings.status, q.status));
      if (q.source) where.push(eq(findings.source, q.source));
      const rows = await ctx.db
        .select({ f: findings, serverName: servers.name })
        .from(findings)
        .leftJoin(servers, eq(servers.id, findings.serverId))
        .where(and(...where))
        .orderBy(desc(findings.createdAt))
        .limit(10_000);
      return rows
        .map((r) => serializeFinding(r.f, r.serverName))
        .sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
    };

    app.get(
      '/findings',
      {
        schema: {
          tags: ['findings'],
          querystring: findingFilters,
          response: { 200: z.object({ items: z.array(findingSchema) }) },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        return { items: (await listFindings(auth.workspaceId, req.query)).slice(0, 1000) };
      },
    );

    app.get(
      '/findings.csv',
      { schema: { tags: ['findings'], querystring: findingFilters } },
      async (req, reply) => {
        const auth = requirePermission(req, 'read');
        const items = await listFindings(auth.workspaceId, req.query);
        const header = [
          'severity',
          'status',
          'blocking',
          'server',
          'rule',
          'title',
          'message',
          'source',
          'created_at',
        ];
        const lines = [header.map(csvEscape).join(',')];
        for (const f of items) {
          lines.push(
            [
              f.severity,
              f.status,
              f.blocking,
              f.serverName,
              f.rule,
              f.title,
              f.message,
              f.source,
              f.createdAt,
            ]
              .map(csvEscape)
              .join(','),
          );
        }
        await audit(ctx.db, auth.workspaceId, actorOf(req), 'findings.exported', null, {
          rows: items.length,
        });
        return reply
          .header('content-type', 'text/csv; charset=utf-8')
          .header(
            'content-disposition',
            `attachment; filename="tulia-findings-${new Date().toISOString().slice(0, 10)}.csv"`,
          )
          .send(`${lines.join('\n')}\n`);
      },
    );
  }) satisfies FastifyPluginAsyncZod;
