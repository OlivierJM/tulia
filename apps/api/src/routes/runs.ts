import { runEvents, runSteps, runs, servers } from '@keelson/db';
import { idParam } from '@keelson/shared';
import { and, asc, desc, eq, gt, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { badRequest, notFound } from '../errors';
import { audit } from '../services/audit';

const TERMINAL = ['succeeded', 'failed', 'cancelled', 'rolled_back'];

export function serializeRun(r: typeof runs.$inferSelect, serverName?: string | null) {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    workflow: r.workflow,
    operationId: r.operationId,
    serverId: r.serverId,
    serverName: serverName ?? null,
    migrationId: r.migrationId,
    planId: r.planId,
    planVersion: r.planVersion,
    state: r.state,
    error: r.error,
    cancelRequested: r.cancelRequested,
    startedAt: r.startedAt?.toISOString() ?? null,
    finishedAt: r.finishedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

export function serializeStep(
  s: typeof runSteps.$inferSelect,
  op?: { description: string } | undefined,
) {
  return {
    id: s.id,
    position: s.position,
    stepKey: s.stepKey,
    title: s.title,
    description: op?.description ?? null,
    operationId: s.operationId,
    tier: s.tier,
    serverId: s.serverId,
    status: s.status,
    attempt: s.attempt,
    scriptHash: s.scriptHash,
    inputHash: s.inputHash,
    output: s.output,
    changes: s.changes,
    error: s.error,
    startedAt: s.startedAt?.toISOString() ?? null,
    finishedAt: s.finishedAt?.toISOString() ?? null,
  };
}

export async function loadRun(ctx: AppContext, workspaceId: string, id: string) {
  const [run] = await ctx.db
    .select()
    .from(runs)
    .where(and(eq(runs.id, id), eq(runs.workspaceId, workspaceId)));
  if (!run) throw notFound('Run');
  return run;
}

export const runRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get(
      '/runs',
      {
        schema: {
          tags: ['runs'],
          querystring: z.object({
            serverId: z.uuid().optional(),
            migrationId: z.uuid().optional(),
            state: z.string().optional(),
            limit: z.coerce.number().int().min(1).max(200).default(50),
          }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const where = [eq(runs.workspaceId, auth.workspaceId)];
        if (req.query.serverId) where.push(eq(runs.serverId, req.query.serverId));
        if (req.query.migrationId) where.push(eq(runs.migrationId, req.query.migrationId));
        if (req.query.state) where.push(eq(runs.state, req.query.state as never));
        const rows = await ctx.db
          .select({ r: runs, serverName: servers.name })
          .from(runs)
          .leftJoin(servers, eq(servers.id, runs.serverId))
          .where(and(...where))
          .orderBy(desc(runs.createdAt))
          .limit(req.query.limit);
        // Runs that touch a server through their steps (discovery of several servers) also count.
        return { items: rows.map((x) => serializeRun(x.r, x.serverName)) };
      },
    );

    app.get('/runs/:id', { schema: { tags: ['runs'], params: idParam } }, async (req) => {
      const auth = requirePermission(req, 'read');
      const run = await loadRun(ctx, auth.workspaceId, req.params.id);
      const steps = await ctx.db
        .select()
        .from(runSteps)
        .where(eq(runSteps.runId, run.id))
        .orderBy(asc(runSteps.position));
      const serverIds = [
        ...new Set(steps.map((s) => s.serverId).filter((x): x is string => Boolean(x))),
      ];
      const names = serverIds.length
        ? await ctx.db
            .select({ id: servers.id, name: servers.name })
            .from(servers)
            .where(inArray(servers.id, serverIds))
        : [];
      const [last] = await ctx.db
        .select({ seq: runEvents.seq })
        .from(runEvents)
        .where(eq(runEvents.runId, run.id))
        .orderBy(desc(runEvents.seq))
        .limit(1);
      return {
        ...serializeRun(run),
        servers: Object.fromEntries(names.map((n) => [n.id, n.name])),
        steps: steps.map((s) => serializeStep(s, ctx.registry.get(s.operationId))),
        lastEventId: last?.seq ?? 0,
      };
    });

    // Server-sent events with Last-Event-ID resume (Part E.4).
    app.get(
      '/runs/:id/events',
      {
        schema: {
          tags: ['runs'],
          params: idParam,
          querystring: z.object({ after: z.coerce.number().optional() }),
        },
      },
      async (req, reply) => {
        const auth = requirePermission(req, 'read');
        const run = await loadRun(ctx, auth.workspaceId, req.params.id);
        let last = Number(req.headers['last-event-id'] ?? req.query.after ?? 0) || 0;
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write('retry: 2000\n\n');
        let closed = false;
        req.raw.on('close', () => {
          closed = true;
        });
        let idleAfterEnd = 0;
        let heartbeat = Date.now();
        while (!closed) {
          const events = await ctx.db
            .select()
            .from(runEvents)
            .where(and(eq(runEvents.runId, run.id), gt(runEvents.seq, last)))
            .orderBy(asc(runEvents.seq))
            .limit(500);
          for (const e of events) {
            res.write(
              `id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify({ ...e.payload, at: e.at.toISOString() })}\n\n`,
            );
            last = e.seq;
          }
          if (events.length === 0) {
            const [cur] = await ctx.db
              .select({ state: runs.state })
              .from(runs)
              .where(eq(runs.id, run.id));
            if (cur && TERMINAL.includes(cur.state)) {
              idleAfterEnd += 1;
              if (idleAfterEnd > 2) {
                res.write(`event: end\ndata: {"state":"${cur.state}"}\n\n`);
                break;
              }
            }
            if (Date.now() - heartbeat > 15_000) {
              res.write(': keepalive\n\n');
              heartbeat = Date.now();
            }
            await new Promise((r) => setTimeout(r, 400));
          }
        }
        res.end();
      },
    );

    app.post('/runs/:id/cancel', { schema: { tags: ['runs'], params: idParam } }, async (req) => {
      const auth = requirePermission(req, 'operations.run');
      const run = await loadRun(ctx, auth.workspaceId, req.params.id);
      if (TERMINAL.includes(run.state)) throw badRequest('This run has already finished.');
      await ctx.engine.cancel(run.id);
      if (run.state === 'waiting_approval' || run.state === 'queued' || run.state === 'paused') {
        await ctx.db
          .update(runs)
          .set({ state: 'cancelled', finishedAt: new Date(), error: 'Cancelled by a user.' })
          .where(eq(runs.id, run.id));
        await ctx.engine.event(run.workspaceId, run.id, 'run.state', { state: 'cancelled' });
      }
      await audit(ctx.db, auth.workspaceId, actorOf(req), 'run.cancelled', {
        type: 'run',
        id: run.id,
      });
      return { ok: true };
    });

    app.post('/runs/:id/retry', { schema: { tags: ['runs'], params: idParam } }, async (req) => {
      const auth = requirePermission(req, 'operations.run');
      const run = await loadRun(ctx, auth.workspaceId, req.params.id);
      if (!['failed', 'waiting_approval', 'paused'].includes(run.state))
        throw badRequest('Only failed or waiting runs can be retried.');
      await ctx.db
        .update(runSteps)
        .set({ status: 'pending' })
        .where(
          and(eq(runSteps.runId, run.id), inArray(runSteps.status, ['failed', 'waiting_approval'])),
        );
      await ctx.db
        .update(runs)
        .set({ state: 'queued', error: null, finishedAt: null, cancelRequested: false })
        .where(eq(runs.id, run.id));
      await ctx.engine.event(run.workspaceId, run.id, 'run.state', { state: 'queued' });
      await audit(ctx.db, auth.workspaceId, actorOf(req), 'run.retried', {
        type: 'run',
        id: run.id,
      });
      await ctx.runner.enqueue(run.id);
      return { ok: true };
    });
  }) satisfies FastifyPluginAsyncZod;
