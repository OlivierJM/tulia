/**
 * The optional AI advisor (ADR 0013): explains one finding. Read-only; nothing it says is executed.
 */
import { findings, servers, workspaces } from '@tulia/db';
import { idParam } from '@tulia/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { ApiError, conflict, notFound } from '../errors';
import { AdvisorError, sanitizeInput } from '../services/advisor';
import { audit } from '../services/audit';

const DISCLAIMER =
  'Suggestions from an AI model, based on redacted data. Tulia never runs them; check before acting.';

export const advisorRoutes = (ctx: AppContext) =>
  (async (app) => {
    const settingsOf = async (workspaceId: string) => {
      const [ws] = await ctx.db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
      return ws?.settings ?? {};
    };
    const enabledFor = async (workspaceId: string) =>
      Boolean(ctx.advisor) && (await settingsOf(workspaceId)).aiAdvisor === true;

    app.get('/advisor', { schema: { tags: ['advisor'] } }, async (req) => {
      const auth = requirePermission(req, 'read');
      return {
        available: Boolean(ctx.advisor),
        enabled: await enabledFor(auth.workspaceId),
        provider: ctx.advisor?.kind ?? null,
        defaultModel: ctx.advisor?.defaultModel ?? null,
        model: ctx.advisor
          ? (await settingsOf(auth.workspaceId)).aiModel || ctx.advisor.defaultModel
          : null,
        disclaimer: DISCLAIMER,
      };
    });

    app.post(
      '/findings/:id/explain',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: { tags: ['advisor'], params: idParam },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        if (!ctx.advisor)
          throw new ApiError(
            404,
            'not_available',
            'The AI advisor is not enabled on this instance.',
          );
        if (!(await enabledFor(auth.workspaceId)))
          throw conflict(
            'The AI advisor is off for this workspace. An owner can switch it on in Settings.',
          );
        const [f] = await ctx.db
          .select()
          .from(findings)
          .where(and(eq(findings.id, req.params.id), eq(findings.workspaceId, auth.workspaceId)));
        if (!f) throw notFound('Finding');
        const fleet = await ctx.db
          .select()
          .from(servers)
          .where(eq(servers.workspaceId, auth.workspaceId));
        const srv = fleet.find((s) => s.id === f.serverId) ?? null;
        // Names, hosts and IPs of every server are replaced before anything leaves the instance.
        const identifying = fleet.flatMap((s) =>
          [s.name, s.host, s.publicIp, s.instanceName].filter((x): x is string => Boolean(x)),
        );
        const input = sanitizeInput(
          {
            finding: {
              rule: f.rule,
              severity: f.severity,
              source: f.source,
              title: f.title,
              message: f.message,
              evidence: f.evidence,
              blocking: f.blocking,
            },
            server: srv
              ? {
                  role: /bitnami/i.test(srv.blueprint ?? '') ? 'Bitnami source' : 'server',
                  os: srv.osFamily,
                  phpVersion: srv.phpVersion,
                  policy: srv.policyStatus,
                }
              : null,
          },
          identifying,
        );
        let advice: Awaited<ReturnType<NonNullable<typeof ctx.advisor>['explain']>>;
        try {
          advice = await ctx.advisor.explain(input, {
            model: (await settingsOf(auth.workspaceId)).aiModel,
          });
        } catch (err) {
          if (err instanceof AdvisorError) throw new ApiError(502, 'advisor_failed', err.message);
          throw err;
        }
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'advisor.explained',
          { type: 'finding', id: f.id },
          { model: (await settingsOf(auth.workspaceId)).aiModel || ctx.advisor.defaultModel },
        );
        const model = (await settingsOf(auth.workspaceId)).aiModel || ctx.advisor.defaultModel;
        return { advice, disclaimer: DISCLAIMER, provider: ctx.advisor.kind, model };
      },
    );
  }) satisfies FastifyPluginAsyncZod;
