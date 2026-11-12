/**
 * Overview dashboard (Part D.3) and the notifications bell (E.8): counts that each link to a filtered
 * list, and the in-app notification feed.
 */
import { approvals, findings, migrations, notifications, runs, servers } from '@keelson/db';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { serializeRun } from './runs';

const count = <T extends string>(values: T[]) =>
  values.reduce<Record<string, number>>((acc, v) => {
    acc[v] = (acc[v] ?? 0) + 1;
    return acc;
  }, {});

export const overviewRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get('/overview', { schema: { tags: ['overview'] } }, async (req) => {
      const auth = requirePermission(req, 'read');
      const ws = auth.workspaceId;
      const srv = await ctx.db.select().from(servers).where(eq(servers.workspaceId, ws));
      const open = await ctx.db
        .select({ severity: findings.severity, serverId: findings.serverId })
        .from(findings)
        .where(and(eq(findings.workspaceId, ws), eq(findings.status, 'open')));
      const migs = await ctx.db
        .select()
        .from(migrations)
        .where(and(eq(migrations.workspaceId, ws), isNull(migrations.signedOffAt)))
        .orderBy(desc(migrations.updatedAt))
        .limit(10);
      const pending = await ctx.db
        .select({ id: approvals.id })
        .from(approvals)
        .where(
          and(
            eq(approvals.workspaceId, ws),
            eq(approvals.decision, 'pending'),
            isNull(approvals.invalidatedAt),
            gt(approvals.expiresAt, new Date()),
          ),
        );
      const recent = await ctx.db
        .select({ r: runs, serverName: servers.name })
        .from(runs)
        .leftJoin(servers, eq(servers.id, runs.serverId))
        .where(eq(runs.workspaceId, ws))
        .orderBy(desc(runs.createdAt))
        .limit(8);
      const names = new Map(srv.map((s) => [s.id, s.name]));
      return {
        servers: { total: srv.length, byStatus: count(srv.map((s) => s.status)) },
        policy: { byStatus: count(srv.map((s) => s.policyStatus)) },
        findings: { open: open.length, bySeverity: count(open.map((f) => f.severity)) },
        migrations: migs.map((m) => ({
          id: m.id,
          name: m.name,
          stage: m.stage,
          status: m.status,
          source: m.sourceServerId ? (names.get(m.sourceServerId) ?? null) : null,
          target: m.targetServerId ? (names.get(m.targetServerId) ?? null) : null,
        })),
        pendingApprovals: pending.length,
        recentRuns: recent.map(({ r, serverName }) => serializeRun(r, serverName)),
      };
    });

    app.get(
      '/notifications',
      {
        schema: {
          tags: ['notifications'],
          querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const rows = await ctx.db
          .select()
          .from(notifications)
          .where(eq(notifications.workspaceId, auth.workspaceId))
          .orderBy(desc(notifications.createdAt))
          .limit(req.query.limit);
        const unread = await ctx.db
          .select({ id: notifications.id })
          .from(notifications)
          .where(
            and(eq(notifications.workspaceId, auth.workspaceId), isNull(notifications.readAt)),
          );
        return {
          unread: unread.length,
          items: rows.map((n) => ({
            id: n.id,
            event: n.event,
            title: n.title,
            body: n.body,
            link: n.link,
            read: Boolean(n.readAt),
            createdAt: n.createdAt.toISOString(),
          })),
        };
      },
    );

    app.post(
      '/notifications/read',
      {
        schema: {
          tags: ['notifications'],
          body: z.object({ ids: z.array(z.uuid()).max(100).optional() }).nullish(),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const where = [
          eq(notifications.workspaceId, auth.workspaceId),
          isNull(notifications.readAt),
        ];
        const ids = req.body?.ids;
        const rows = await ctx.db
          .update(notifications)
          .set({ readAt: new Date() })
          .where(ids?.length ? and(...where, inArray(notifications.id, ids)) : and(...where))
          .returning({ id: notifications.id });
        return { marked: rows.length };
      },
    );
  }) satisfies FastifyPluginAsyncZod;
