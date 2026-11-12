import { servers, sshKeys } from '@keelson/db';
import { inspectPrivateKey } from '@keelson/ops';
import { createSshKeySchema, idParam, sshKeySchema } from '@keelson/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { badRequest, conflict, notFound } from '../errors';
import { audit } from '../services/audit';
import { serializeSshKey } from '../services/serialize';

export const sshKeyRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get(
      '/ssh-keys',
      {
        schema: {
          tags: ['ssh-keys'],
          response: { 200: z.object({ items: z.array(sshKeySchema) }) },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const rows = await ctx.db
          .select()
          .from(sshKeys)
          .where(eq(sshKeys.workspaceId, auth.workspaceId))
          .orderBy(asc(sshKeys.name));
        return { items: rows.map(serializeSshKey) };
      },
    );

    app.post(
      '/ssh-keys',
      { schema: { tags: ['ssh-keys'], body: createSshKeySchema, response: { 201: sshKeySchema } } },
      async (req, reply) => {
        const auth = requirePermission(req, 'servers.write');
        let info: ReturnType<typeof inspectPrivateKey>;
        try {
          info = inspectPrivateKey(req.body.privateKey, req.body.name);
        } catch (err) {
          throw badRequest(
            `${(err as Error).message} Keelson needs an unencrypted OpenSSH private key (ed25519 or RSA).`,
          );
        }
        const [dup] = await ctx.db
          .select({ id: sshKeys.id })
          .from(sshKeys)
          .where(and(eq(sshKeys.workspaceId, auth.workspaceId), eq(sshKeys.name, req.body.name)));
        if (dup) throw conflict(`An SSH key named ${req.body.name} already exists.`);
        const [row] = await ctx.db
          .insert(sshKeys)
          .values({
            workspaceId: auth.workspaceId,
            name: req.body.name,
            publicKey: info.publicKey,
            fingerprint: info.fingerprint,
            keyType: info.keyType,
            privateKeyEnc: await ctx.vault.encrypt(req.body.privateKey),
          })
          .returning();
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'ssh_key.created',
          { type: 'ssh_key', id: row!.id },
          {
            name: row!.name,
            fingerprint: row!.fingerprint,
          },
        );
        reply.code(201);
        return serializeSshKey(row!);
      },
    );

    app.delete(
      '/ssh-keys/:id',
      { schema: { tags: ['ssh-keys'], params: idParam } },
      async (req, reply) => {
        const auth = requirePermission(req, 'servers.write');
        const [row] = await ctx.db
          .select()
          .from(sshKeys)
          .where(and(eq(sshKeys.id, req.params.id), eq(sshKeys.workspaceId, auth.workspaceId)));
        if (!row) throw notFound('SSH key');
        const users = await ctx.db
          .select({ name: servers.name })
          .from(servers)
          .where(eq(servers.sshKeyId, row.id));
        if (users.length > 0) {
          throw conflict(
            `This key is used by ${users.map((u) => u.name).join(', ')}. Assign another key first.`,
          );
        }
        await ctx.db.delete(sshKeys).where(eq(sshKeys.id, row.id));
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'ssh_key.deleted',
          { type: 'ssh_key', id: row.id },
          {
            name: row.name,
          },
        );
        return reply.code(204).send();
      },
    );
  }) satisfies FastifyPluginAsyncZod;
