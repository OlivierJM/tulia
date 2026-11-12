import {
  auditEvents,
  findings,
  runEvents,
  runSteps,
  runs,
  servers,
  sshKeys,
  workspaces,
} from '@keelson/db';
import { Vault } from '@keelson/db/crypto';
import { startTestDatabase, type TestDatabase } from '@keelson/db/testing';
import { eq } from 'drizzle-orm';
import sodium from 'libsodium-wrappers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildRegistry } from '../catalog';
import { defineOperation } from '../catalog/types';
import { SshExecutor } from '../ssh/executor';
import { type SshContainer, startSshContainer } from '../testing';
import { Engine } from './engine';
import { createRun } from './runs';

const LEAKY = defineOperation({
  id: 'TEST_LEAKY',
  title: 'Test: prints a secret',
  description: 'test',
  tier: 'read',
  kind: 'local',
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  timeoutMs: 5000,
  allowedPaths: [],
  privilege: 'user',
  idempotencyKey: () => 'leaky',
  execute: async (_i, ctx) => {
    ctx.log('DB_PASSWORD=very-secret-value-123');
    ctx.log('-----BEGIN OPENSSH PRIVATE KEY-----');
    ctx.log('b3BlbnNzaC1rZXktdjEAAAAA');
    ctx.log('-----END OPENSSH PRIVATE KEY-----');
    ctx.log('done');
    return { output: { ok: true }, changes: [] };
  },
});

const ADDITIVE = defineOperation({
  ...LEAKY,
  id: 'TEST_ADDITIVE',
  tier: 'additive',
  idempotencyKey: () => 'add',
});

let t: TestDatabase;
let box: SshContainer;
let vault: Vault;
let workspaceId: string;
let serverId: string;
const registry = buildRegistry([LEAKY, ADDITIVE]);

function engine(allowRemote: boolean) {
  return new Engine(
    {
      db: t.db,
      vault,
      executorFor: () => new SshExecutor(),
      lightsail: async () => null,
      github: async () => null,
      allowRemote,
    },
    registry,
  );
}

async function run(e: Engine, operationId: string) {
  const id = await createRun(t.db, registry, {
    workspaceId,
    kind: 'operation',
    title: operationId,
    createdBy: null,
    steps: [{ stepKey: 'only', operationId, serverId, input: {} }],
  });
  const state = await e.executeRun(id);
  const [step] = await t.db.select().from(runSteps).where(eq(runSteps.runId, id));
  return { id, state, step: step! };
}

beforeAll(async () => {
  await sodium.ready;
  [t, box] = await Promise.all([startTestDatabase(), startSshContainer('ubuntu-target')]);
  vault = await Vault.create(sodium.crypto_secretbox_keygen());
  const [ws] = await t.db.insert(workspaces).values({ name: 'W', slug: 'w' }).returning();
  workspaceId = ws!.id;
  const [key] = await t.db
    .insert(sshKeys)
    .values({
      workspaceId,
      name: 'k',
      publicKey: box.publicKey,
      privateKeyEnc: await vault.encrypt(box.privateKey),
      fingerprint: 'x',
      keyType: 'ssh-ed25519',
    })
    .returning();
  const [srv] = await t.db
    .insert(servers)
    .values({
      workspaceId,
      name: 'target',
      host: box.host,
      port: box.port,
      sshUser: box.user,
      sshKeyId: key!.id,
    })
    .returning();
  serverId = srv!.id;
});
afterAll(async () => {
  await Promise.all([t?.stop(), box?.stop()]);
});

describe('engine', () => {
  it('refuses real servers unless KEELSON_ALLOW_REMOTE=1', async () => {
    const r = await run(engine(false), 'SCAN_HOST_KEY');
    expect(r.state).toBe('failed');
    expect(r.step.error).toMatch(/KEELSON_ALLOW_REMOTE/);
  });

  it('refuses hosts that are not on the allowlist', async () => {
    const r = await run(engine(true), 'SCAN_HOST_KEY');
    expect(r.step.error).toMatch(/allowlist/);
  });

  it('scans the host key, stores it unpinned, and audits the run', async () => {
    await t.db
      .update(workspaces)
      .set({ settings: { remoteAllowlist: [box.host] } })
      .where(eq(workspaces.id, workspaceId));
    const r = await run(engine(true), 'SCAN_HOST_KEY');
    expect(r.state).toBe('succeeded');
    const [srv] = await t.db.select().from(servers).where(eq(servers.id, serverId));
    expect(srv!.hostKeyFingerprint).toMatch(/^SHA256:/);
    expect(srv!.hostKeyPinnedAt).toBeNull();
    const audit = await t.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'operation.executed'));
    const last = audit.at(-1)!;
    expect(last.metadata).toMatchObject({ operationId: 'SCAN_HOST_KEY', result: 'succeeded' });
    expect(last.metadata.inputSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('raises a blocking finding instead of re-pinning a changed key', async () => {
    await t.db
      .update(servers)
      .set({
        hostKeyPinnedAt: new Date(),
        hostKeyFingerprint: 'SHA256:somethingElseEntirelyXXXXXXXXXXXXXXXXXXXXXX',
      })
      .where(eq(servers.id, serverId));
    const r = await run(engine(true), 'SCAN_HOST_KEY');
    expect(r.state).toBe('succeeded');
    const f = await t.db.select().from(findings).where(eq(findings.rule, 'host_key.changed'));
    expect(f).toHaveLength(1);
    expect(f[0]!.blocking).toBe(true);
    const [srv] = await t.db.select().from(servers).where(eq(servers.id, serverId));
    expect(srv!.hostKeyFingerprint).toBe('SHA256:somethingElseEntirelyXXXXXXXXXXXXXXXXXXXXXX');
  });

  it('redacts secrets in stored output and streamed events', async () => {
    const r = await run(engine(true), 'TEST_LEAKY');
    expect(r.state).toBe('succeeded');
    expect(r.step.output).not.toContain('very-secret-value-123');
    expect(r.step.output).not.toContain('b3BlbnNzaC1rZXktdjEAAAAA');
    expect(r.step.output).toContain('done');
    const events = await t.db.select().from(runEvents).where(eq(runEvents.runId, r.id));
    const all = JSON.stringify(events);
    expect(all).not.toContain('very-secret-value-123');
    expect(all).not.toContain('b3BlbnNzaC1rZXktdjEAAAAA');
  });

  it('holds additive steps outside an approved plan', async () => {
    const r = await run(engine(true), 'TEST_ADDITIVE');
    expect(r.state).toBe('waiting_approval');
    expect(r.step.status).toBe('waiting_approval');
    const [row] = await t.db.select().from(runs).where(eq(runs.id, r.id));
    expect(row!.state).toBe('waiting_approval');
  });
});
