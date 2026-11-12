import { loadScript } from '@keelson/ops';
import { tierExplanations } from '@keelson/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { notFound } from '../errors';

/** Read-only operation catalog (Part D.3 "Operations"). */
export const operationRoutes = (ctx: AppContext) =>
  (async (app) => {
    const describe = (id: string, withScript: boolean) => {
      const op = ctx.registry.get(id);
      if (!op) throw notFound('Operation');
      const script = op.script ? loadScript(op.script) : null;
      return {
        id: op.id,
        title: op.title,
        description: op.description,
        tier: op.tier,
        tierExplanation: tierExplanations[op.tier],
        kind: op.kind,
        privilege: op.privilege,
        timeoutSeconds: Math.round(op.timeoutMs / 1000),
        rollback: op.rollback ?? null,
        allowedPaths: op.allowedPaths,
        inputSchema: z.toJSONSchema(op.input, { unrepresentable: 'any' }),
        scriptName: op.script ?? null,
        scriptSha256: script?.sha256 ?? null,
        ...(withScript ? { script: script?.content ?? null } : {}),
      };
    };
    app.get('/operations', { schema: { tags: ['operations'] } }, async (req) => {
      requirePermission(req, 'read');
      return { items: [...ctx.registry.keys()].map((id) => describe(id, false)) };
    });
    app.get(
      '/operations/:opId',
      {
        schema: { tags: ['operations'], params: z.object({ opId: z.string().regex(/^[A-Z_]+$/) }) },
      },
      async (req) => {
        requirePermission(req, 'read');
        return describe(req.params.opId, true);
      },
    );
  }) satisfies FastifyPluginAsyncZod;
