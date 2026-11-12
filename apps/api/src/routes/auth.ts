import { memberships, sessions, users } from '@keelson/db';
import {
  loginRequestSchema,
  sessionSchema,
  totpEnrollSchema,
  totpVerifySchema,
} from '@keelson/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { dummyPasswordHash, verifyPassword } from '../auth/passwords';
import { actorOf, createSession, requireAuth, SESSION_COOKIE, sha256 } from '../auth/plugin';
import { newTotpSecret, totpFor, verifyTotp } from '../auth/totp';
import type { AppContext } from '../context';
import { ApiError, badRequest, forbidden } from '../errors';
import { audit } from '../services/audit';
import { buildSessionInfo } from './session-info';

const invalidLogin = () =>
  new ApiError(401, 'invalid_credentials', 'The email or password is not correct.');

export const authRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.post(
      '/auth/login',
      {
        config: {
          rateLimit: {
            max: 10,
            timeWindow: '1 minute',
            keyGenerator: (req) =>
              `${req.ip}:${String((req.body as { email?: string })?.email ?? '').toLowerCase()}`,
          },
        },
        schema: { tags: ['auth'], body: loginRequestSchema, response: { 200: sessionSchema } },
      },
      async (req, reply) => {
        const email = req.body.email.toLowerCase();
        const [user] = await ctx.db.select().from(users).where(eq(users.email, email));
        if (!user) {
          await verifyPassword(await dummyPasswordHash(), req.body.password);
          await audit(
            ctx.db,
            null,
            { id: null, label: email, ip: req.ip },
            'auth.login_failed',
            null,
            { reason: 'unknown_user' },
          );
          throw invalidLogin();
        }
        if (!(await verifyPassword(user.passwordHash, req.body.password))) {
          await audit(
            ctx.db,
            null,
            { id: user.id, label: email, ip: req.ip },
            'auth.login_failed',
            { type: 'user', id: user.id },
            { reason: 'password' },
          );
          throw invalidLogin();
        }
        if (user.totpEnabled) {
          if (!req.body.totp)
            throw new ApiError(
              401,
              'totp_required',
              'Enter the 6-digit code from your authenticator app.',
            );
          const secret = await ctx.vault.decrypt(user.totpSecretEnc!);
          if (!verifyTotp(secret, user.email, req.body.totp)) {
            await audit(
              ctx.db,
              null,
              { id: user.id, label: email, ip: req.ip },
              'auth.login_failed',
              { type: 'user', id: user.id },
              { reason: 'totp' },
            );
            throw new ApiError(
              401,
              'invalid_totp',
              'That code is not valid. Codes change every 30 seconds.',
            );
          }
        }
        const [membership] = await ctx.db
          .select()
          .from(memberships)
          .where(eq(memberships.userId, user.id))
          .orderBy(asc(memberships.createdAt))
          .limit(1);
        if (!membership) throw forbidden('This account is not a member of any workspace.');
        const { csrfToken } = await createSession(ctx, reply, {
          userId: user.id,
          workspaceId: membership.workspaceId,
          ip: req.ip,
          userAgent: req.headers['user-agent'],
        });
        await ctx.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
        await audit(
          ctx.db,
          membership.workspaceId,
          { id: user.id, label: email, ip: req.ip },
          'auth.login',
          { type: 'user', id: user.id },
        );
        return buildSessionInfo(ctx, user.id, membership.workspaceId, csrfToken);
      },
    );

    app.post('/auth/logout', { schema: { tags: ['auth'] } }, async (req, reply) => {
      const token = req.cookies[SESSION_COOKIE];
      if (token) await ctx.db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
      if (req.auth) await audit(ctx.db, req.auth.workspaceId, actorOf(req), 'auth.logout');
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.code(204).send();
    });

    app.get(
      '/auth/session',
      { schema: { tags: ['auth'], response: { 200: sessionSchema } } },
      async (req) => {
        const auth = requireAuth(req);
        return buildSessionInfo(ctx, auth.userId, auth.workspaceId, auth.csrfToken);
      },
    );

    app.post(
      '/auth/switch-workspace',
      {
        schema: {
          tags: ['auth'],
          body: z.object({ workspaceId: z.uuid() }),
          response: { 200: sessionSchema },
        },
      },
      async (req) => {
        const auth = requireAuth(req);
        const [m] = await ctx.db
          .select()
          .from(memberships)
          .where(
            and(
              eq(memberships.userId, auth.userId),
              eq(memberships.workspaceId, req.body.workspaceId),
            ),
          );
        if (!m) throw forbidden('You are not a member of that workspace.');
        await ctx.db
          .update(sessions)
          .set({ workspaceId: m.workspaceId })
          .where(eq(sessions.id, auth.sessionId));
        return buildSessionInfo(ctx, auth.userId, m.workspaceId, auth.csrfToken);
      },
    );

    // TOTP enrollment: enroll returns the secret once; verify turns it on.
    app.post(
      '/auth/totp/enroll',
      { schema: { tags: ['auth'], response: { 200: totpEnrollSchema } } },
      async (req) => {
        const auth = requireAuth(req);
        const [user] = await ctx.db.select().from(users).where(eq(users.id, auth.userId));
        if (user?.totpEnabled) throw badRequest('Two-factor authentication is already on.');
        const secret = newTotpSecret();
        await ctx.db
          .update(users)
          .set({ totpSecretEnc: await ctx.vault.encrypt(secret), totpEnabled: false })
          .where(eq(users.id, auth.userId));
        return { secret, otpauthUrl: totpFor(secret, auth.userEmail).toString() };
      },
    );

    app.post(
      '/auth/totp/verify',
      { schema: { tags: ['auth'], body: totpVerifySchema } },
      async (req, reply) => {
        const auth = requireAuth(req);
        const [user] = await ctx.db.select().from(users).where(eq(users.id, auth.userId));
        if (!user?.totpSecretEnc) throw badRequest('Start enrollment first.');
        const secret = await ctx.vault.decrypt(user.totpSecretEnc);
        if (!verifyTotp(secret, user.email, req.body.code)) {
          throw new ApiError(
            400,
            'invalid_totp',
            'That code is not valid. Check the time on your phone and try again.',
          );
        }
        await ctx.db.update(users).set({ totpEnabled: true }).where(eq(users.id, auth.userId));
        await audit(ctx.db, auth.workspaceId, actorOf(req), 'auth.totp_enabled', {
          type: 'user',
          id: auth.userId,
        });
        return reply.code(204).send();
      },
    );

    app.post(
      '/auth/totp/disable',
      { schema: { tags: ['auth'], body: totpVerifySchema } },
      async (req, reply) => {
        const auth = requireAuth(req);
        const [user] = await ctx.db.select().from(users).where(eq(users.id, auth.userId));
        if (!user?.totpEnabled || !user.totpSecretEnc)
          throw badRequest('Two-factor authentication is not on.');
        if (!verifyTotp(await ctx.vault.decrypt(user.totpSecretEnc), user.email, req.body.code)) {
          throw new ApiError(400, 'invalid_totp', 'That code is not valid.');
        }
        await ctx.db
          .update(users)
          .set({ totpEnabled: false, totpSecretEnc: null })
          .where(eq(users.id, auth.userId));
        await audit(ctx.db, auth.workspaceId, actorOf(req), 'auth.totp_disabled', {
          type: 'user',
          id: auth.userId,
        });
        return reply.code(204).send();
      },
    );
  }) satisfies FastifyPluginAsyncZod;
