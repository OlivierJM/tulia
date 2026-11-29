import { idParam } from '@tulia/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import {
  databaseBackupState,
  openDatabaseBackup,
  requestDatabaseBackup,
} from '../services/server-actions';

/** Database backups of a server, made as approved server actions and kept on that server. */
export const databaseBackupRoutes = (ctx: AppContext) =>
  (async (app) => {
    const schema = { tags: ['servers'], params: idParam };

    app.get('/servers/:id/database-backups', { schema }, async (req) => {
      const auth = requirePermission(req, 'read');
      return databaseBackupState(ctx, auth.workspaceId, req.params.id);
    });

    app.post('/servers/:id/database-backups', { schema }, async (req, reply) => {
      const auth = requirePermission(req, 'operations.run');
      const out = await requestDatabaseBackup(ctx, auth, actorOf(req), req.params.id);
      reply.code(201);
      return out;
    });

    // Streamed from the server over SSH; nothing is written to Tulia's disk.
    app.get('/database-backups/:id/download', { schema }, async (req, reply) => {
      const auth = requirePermission(req, 'backups.download');
      const file = await openDatabaseBackup(ctx, auth.workspaceId, actorOf(req), req.params.id);
      reply
        .header('content-type', 'application/gzip')
        .header('cache-control', 'no-store')
        .header('content-disposition', `attachment; filename="${file.filename}"`);
      if (file.bytes !== null) reply.header('content-length', file.bytes);
      return reply.send(file.stream);
    });
  }) satisfies FastifyPluginAsyncZod;
