import { createHash, timingSafeEqual } from 'node:crypto';
import { brand } from '@keelson/brand';
import { memberships, sessions, users, workspaces } from '@keelson/db';
import { randomToken } from '@keelson/db/crypto';
import { can, type Permission, type Role } from '@keelson/shared';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context';
import { forbidden, unauthorized } from '../errors';
import type { Actor } from '../services/audit';

export const SESSION_COOKIE = `${brand.cookiePrefix}session`;
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface AuthState {
  sessionId: string;
  userId: string;
  userName: string;
  userEmail: string;
  workspaceId: string;
  role: Role;
  csrfToken: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthState | null;
  }
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(
  ctx: AppContext,
  reply: FastifyReply,
  input: { userId: string; workspaceId: string; ip?: string; userAgent?: string },
): Promise<{ csrfToken: string }> {
  const token = await randomToken(32);
  const csrfToken = await randomToken(24);
  await ctx.db.insert(sessions).values({
    userId: input.userId,
    workspaceId: input.workspaceId,
    tokenHash: sha256(token),
    csrfToken,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    ip: input.ip ?? null,
    userAgent: input.userAgent?.slice(0, 300) ?? null,
  });
  reply.setCookie(SESSION_COOKIE, token, cookieOptions(ctx));
  return { csrfToken };
}

export function cookieOptions(ctx: AppContext) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    // Secure whenever Keelson is served over https; plain-http localhost installs still work.
    secure: (ctx.config.KEELSON_PUBLIC_URL ?? '').startsWith('https://'),
    maxAge: SESSION_TTL_MS / 1000,
  };
}

/** Resolves the session cookie into request.auth (or null). Slides the expiry on activity. */
export async function resolveSession(
  ctx: AppContext,
  req: FastifyRequest,
): Promise<AuthState | null> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return null;
  const rows = await ctx.db
    .select({
      session: sessions,
      user: { id: users.id, name: users.name, email: users.email },
      role: memberships.role,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(
      memberships,
      and(
        eq(memberships.userId, sessions.userId),
        eq(memberships.workspaceId, sessions.workspaceId),
      ),
    )
    .innerJoin(workspaces, eq(workspaces.id, sessions.workspaceId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const row = rows[0];
  if (!row?.session.mfaSatisfied) return null;
  if (Date.now() - row.session.lastSeenAt.getTime() > 60_000) {
    await ctx.db
      .update(sessions)
      .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + SESSION_TTL_MS) })
      .where(eq(sessions.id, row.session.id));
  }
  return {
    sessionId: row.session.id,
    userId: row.user.id,
    userName: row.user.name,
    userEmail: row.user.email,
    workspaceId: row.session.workspaceId,
    role: row.role,
    csrfToken: row.session.csrfToken,
  };
}

/** Double-submit CSRF check for cookie-authenticated mutations. */
export function checkCsrf(req: FastifyRequest): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const header = req.headers['x-csrf-token'];
  if (!req.auth || typeof header !== 'string') return false;
  const a = Buffer.from(header);
  const b = Buffer.from(req.auth.csrfToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function requireAuth(req: FastifyRequest): AuthState {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

export function requirePermission(req: FastifyRequest, permission: Permission): AuthState {
  const auth = requireAuth(req);
  if (!can(auth.role, permission)) throw forbidden();
  return auth;
}

export function actorOf(req: FastifyRequest): Actor {
  return req.auth
    ? { id: req.auth.userId, label: req.auth.userEmail, ip: req.ip }
    : { id: null, label: 'anonymous', ip: req.ip };
}
