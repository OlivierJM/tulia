import { idParam } from '@tulia/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { phpState, requestPhpAction } from '../services/server-actions';

/** PHP versions on a server: what the latest scan found, and changes as approved server actions. */
export const phpRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get('/servers/:id/php', { schema: { tags: ['servers'], params: idParam } }, async (req) => {
      const auth = requirePermission(req, 'read');
      return phpState(ctx, auth.workspaceId, req.params.id);
    });

    app.post(
      '/servers/:id/php-actions',
      {
        schema: {
          tags: ['servers'],
          params: idParam,
          body: z.object({
            action: z.enum(['set_default', 'remove']),
            version: z.string().regex(/^[5-8]\.\d$/),
          }),
        },
      },
      async (req, reply) => {
        const auth = requirePermission(req, 'operations.run');
        const out = await requestPhpAction(ctx, auth, actorOf(req), req.params.id, req.body);
        reply.code(201);
        return out;
      },
    );
  }) satisfies FastifyPluginAsyncZod;
