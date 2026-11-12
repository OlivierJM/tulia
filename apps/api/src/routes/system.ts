import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { runDoctor } from '../services/doctor';

export const systemRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get('/system/doctor', { schema: { tags: ['system'] } }, async (req) => {
      const auth = requirePermission(req, 'workspace.manage');
      return { version: ctx.version, checks: await runDoctor(ctx, auth.workspaceId) };
    });
  }) satisfies FastifyPluginAsyncZod;
