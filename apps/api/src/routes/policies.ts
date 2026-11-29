import { evaluatePhpVersion, loadDriftRules } from '@tulia/analyzers';
import { servers } from '@tulia/db';
import { latestDiscovery, phpPolicy, readPolicy } from '@tulia/ops';
import type { DiscoveryData } from '@tulia/shared';
import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';

export const policyRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get('/policies', { schema: { tags: ['policies'] } }, async (req) => {
      const auth = requirePermission(req, 'read');
      const php = phpPolicy();
      const drift = loadDriftRules(readPolicy('drift-rules.yaml'));
      const rows = await ctx.db
        .select()
        .from(servers)
        .where(eq(servers.workspaceId, auth.workspaceId))
        .orderBy(asc(servers.name));
      return {
        php,
        drift: drift.map((r) => ({
          id: r.id,
          title: r.title,
          severity: r.severity,
          targets: r.targets,
          message: r.message,
          fix: r.fix,
        })),
        compliance: await Promise.all(
          rows.map(async (s) => {
            const disc = s.lastDiscoveryAt ? await latestDiscovery(ctx.db, s.id) : null;
            const v = evaluatePhpVersion(s.lastDiscoveryAt ? s.phpVersion : null, php, {
              laravelVersion:
                (disc?.data as DiscoveryData | undefined)?.app?.laravelVersion ?? null,
            });
            return {
              serverId: s.id,
              name: s.name,
              phpVersion: s.phpVersion,
              discovered: Boolean(s.lastDiscoveryAt),
              compliant: v.compliant,
              status: v.status,
              reason: v.reason,
            };
          }),
        ),
      };
    });
  }) satisfies FastifyPluginAsyncZod;
