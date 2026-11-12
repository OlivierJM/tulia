import { memberships, users, workspaces } from '@keelson/db';
import { seedDemoWorkspace } from '@keelson/db/seed';
import { sessionSchema, setupRequestSchema, setupStatusSchema } from '@keelson/shared';
import { count } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { hashPassword } from '../auth/passwords';
import { createSession } from '../auth/plugin';
import type { AppContext } from '../context';
import { ApiError } from '../errors';
import { audit } from '../services/audit';
import { checkSetupToken, consumeSetupToken } from '../services/setup-token';
import type { RouteHooks } from './index';
import { buildSessionInfo } from './session-info';

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'workspace'
  );
}

export async function needsSetup(ctx: AppContext): Promise<boolean> {
  const [row] = await ctx.db.select({ n: count() }).from(users);
  return (row?.n ?? 0) === 0;
}

export const setupRoutes = (ctx: AppContext, hooks: RouteHooks) =>
  (async (app) => {
    app.get(
      '/setup/status',
      { schema: { tags: ['setup'], response: { 200: setupStatusSchema } } },
      async () => ({
        needsSetup: await needsSetup(ctx),
        demoEnabled: ctx.config.KEELSON_DEMO === '1',
        fakeIntegrations: ctx.config.KEELSON_FAKE_INTEGRATIONS === '1',
        version: ctx.version,
      }),
    );

    app.post(
      '/setup',
      {
        config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
        schema: { tags: ['setup'], body: setupRequestSchema, response: { 201: sessionSchema } },
      },
      async (req, reply) => {
        if (!(await needsSetup(ctx))) {
          throw new ApiError(
            409,
            'already_set_up',
            'This Keelson instance already has an owner. Sign in instead.',
          );
        }
        if (!checkSetupToken(ctx.config.KEELSON_DATA_DIR, req.body.token)) {
          throw new ApiError(
            403,
            'invalid_setup_token',
            'The setup link is not valid. Use the link printed in the Keelson container logs.',
          );
        }
        const { workspaceName, name, email, password, demo } = req.body;
        const passwordHash = await hashPassword(password);
        const created = await ctx.db.transaction(async (tx) => {
          const [ws] = await tx
            .insert(workspaces)
            .values({ name: workspaceName, slug: slugify(workspaceName), isDemo: demo })
            .returning();
          const [user] = await tx
            .insert(users)
            .values({ name, email: email.toLowerCase(), passwordHash })
            .returning();
          await tx
            .insert(memberships)
            .values({ workspaceId: ws!.id, userId: user!.id, role: 'owner' });
          return { ws: ws!, user: user! };
        });
        consumeSetupToken(ctx.config.KEELSON_DATA_DIR);
        const actor = { id: created.user.id, label: created.user.email, ip: req.ip };
        await audit(
          ctx.db,
          created.ws.id,
          actor,
          'workspace.created',
          { type: 'workspace', id: created.ws.id },
          {
            name: workspaceName,
            demo,
          },
        );
        await audit(
          ctx.db,
          created.ws.id,
          actor,
          'member.added',
          { type: 'user', id: created.user.id },
          { role: 'owner' },
        );
        if (demo)
          await seedDemoWorkspace(ctx.db, ctx.vault, {
            workspaceId: created.ws.id,
            ownerId: created.user.id,
          });
        await hooks.onWorkspaceCreated?.(created.ws.id, created.user.id, demo);
        const { csrfToken } = await createSession(ctx, reply, {
          userId: created.user.id,
          workspaceId: created.ws.id,
          ip: req.ip,
          userAgent: req.headers['user-agent'],
        });
        reply.code(201);
        return buildSessionInfo(ctx, created.user.id, created.ws.id, csrfToken);
      },
    );
  }) satisfies FastifyPluginAsyncZod;
