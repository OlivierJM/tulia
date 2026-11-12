import { findings, servers } from '@keelson/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineOperation } from './types';

export function knownHostsLine(host: string, port: number, publicKey: string): string {
  return `${port === 22 ? host : `[${host}]:${port}`} ${publicKey}`;
}

export const SCAN_HOST_KEY = defineOperation({
  id: 'SCAN_HOST_KEY',
  title: 'Scan host key',
  description:
    'Fetches the SSH host key the server presents and shows its fingerprint so you can confirm it before Keelson pins it. Also renders the known_hosts line for CI.',
  tier: 'read',
  kind: 'local',
  input: z.object({}),
  output: z.object({
    keyType: z.string(),
    publicKey: z.string(),
    fingerprint: z.string(),
    knownHostsLine: z.string(),
    changed: z.boolean(),
  }),
  timeoutMs: 30_000,
  allowedPaths: [],
  privilege: 'user',
  retries: 1,
  idempotencyKey: (_i, server) => `scan:${server?.id}`,
  execute: async (_input, ctx) => {
    if (!ctx.server) throw new Error('SCAN_HOST_KEY needs a server');
    await ctx.assertRemoteAllowed();
    const key = await ctx.executor.scanHostKey(ctx.server.host, ctx.server.port);
    ctx.log(`${ctx.server.host}:${ctx.server.port} presented ${key.keyType} ${key.fingerprint}`);
    const changed = Boolean(
      ctx.server.hostKeyPinnedAt && ctx.server.hostKeyFingerprint !== key.fingerprint,
    );
    return {
      output: {
        ...key,
        knownHostsLine: knownHostsLine(ctx.server.host, ctx.server.port, key.publicKey),
        changed,
      },
      changes: [],
    };
  },
  persist: async (out, _input, ctx) => {
    const server = ctx.server!;
    if (out.changed) {
      // Never overwrite a pin silently: raise a blocking finding instead.
      await ctx.db.insert(findings).values({
        workspaceId: ctx.workspaceId,
        serverId: server.id,
        source: 'host-key',
        rule: 'host_key.changed',
        severity: 'critical',
        title: 'The host key changed',
        message: `The pinned key is ${server.hostKeyFingerprint}; the server now presents ${out.fingerprint}. Keelson will not connect until you confirm the new key.`,
        blocking: true,
        evidence: { pinned: server.hostKeyFingerprint, presented: out.fingerprint },
      });
      return;
    }
    if (!server.hostKeyPinnedAt) {
      await ctx.db
        .update(servers)
        .set({
          hostKey: out.publicKey,
          hostKeyType: out.keyType,
          hostKeyFingerprint: out.fingerprint,
        })
        .where(eq(servers.id, server.id));
    }
  },
});
