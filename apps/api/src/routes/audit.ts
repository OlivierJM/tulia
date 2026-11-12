import { auditEvents } from '@keelson/db';
import { auditEventSchema, cursorQuery, page } from '@keelson/shared';
import { and, desc, eq, gte, ilike, lt, lte, or, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { audit } from '../services/audit';
import { decodeCursor, pageOf } from '../services/pagination';
import { serializeAudit } from '../services/serialize';

const filters = z.object({
  action: z.string().optional(),
  actor: z.string().optional(),
  targetId: z.string().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

function whereFor(workspaceId: string, q: z.infer<typeof filters>): SQL[] {
  const where: SQL[] = [eq(auditEvents.workspaceId, workspaceId)];
  if (q.action) where.push(ilike(auditEvents.action, `${q.action}%`));
  if (q.actor) where.push(ilike(auditEvents.actorLabel, `%${q.actor}%`));
  if (q.targetId) where.push(eq(auditEvents.targetId, q.targetId));
  if (q.from) where.push(gte(auditEvents.at, new Date(q.from)));
  if (q.to) where.push(lte(auditEvents.at, new Date(q.to)));
  return where;
}

export function csvEscape(value: unknown): string {
  const s =
    value === null || value === undefined
      ? ''
      : typeof value === 'string'
        ? value
        : JSON.stringify(value);
  // Neutralise spreadsheet formulas and quote every field.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export const auditRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get(
      '/audit-events',
      {
        schema: {
          tags: ['audit'],
          querystring: cursorQuery.extend(filters.shape),
          response: { 200: page(auditEventSchema) },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const where = whereFor(auth.workspaceId, req.query);
        const cursor = decodeCursor(req.query.cursor);
        if (cursor) {
          where.push(
            or(
              lt(auditEvents.at, cursor.at),
              and(eq(auditEvents.at, cursor.at), lt(auditEvents.id, cursor.id)),
            )!,
          );
        }
        const rows = await ctx.db
          .select()
          .from(auditEvents)
          .where(and(...where))
          .orderBy(desc(auditEvents.at), desc(auditEvents.id))
          .limit(req.query.limit + 1);
        const p = pageOf(rows, req.query.limit, (r) => ({ at: r.at, id: r.id }));
        return { items: p.items.map(serializeAudit), nextCursor: p.nextCursor };
      },
    );

    app.get(
      '/audit-events.csv',
      { schema: { tags: ['audit'], querystring: filters } },
      async (req, reply) => {
        const auth = requirePermission(req, 'audit.export');
        const rows = await ctx.db
          .select()
          .from(auditEvents)
          .where(and(...whereFor(auth.workspaceId, req.query)))
          .orderBy(desc(auditEvents.at))
          .limit(50_000);
        const header = ['at', 'actor', 'action', 'target_type', 'target_id', 'ip', 'metadata'];
        const lines = [header.map(csvEscape).join(',')];
        for (const r of rows) {
          lines.push(
            [r.at.toISOString(), r.actorLabel, r.action, r.targetType, r.targetId, r.ip, r.metadata]
              .map(csvEscape)
              .join(','),
          );
        }
        await audit(ctx.db, auth.workspaceId, actorOf(req), 'audit.exported', null, {
          rows: rows.length,
        });
        return reply
          .header('content-type', 'text/csv; charset=utf-8')
          .header(
            'content-disposition',
            `attachment; filename="keelson-audit-${new Date().toISOString().slice(0, 10)}.csv"`,
          )
          .send(`${lines.join('\n')}\n`);
      },
    );
  }) satisfies FastifyPluginAsyncZod;
