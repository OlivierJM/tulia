/**
 * Integration harness for multi-server operations: a Postgres, an engine with the real SSH executor,
 * and a migration with an approved plan so additive steps can run.
 */
import { approvals, migrations, plans, runs, servers, sshKeys, workspaces } from '@keelson/db';
import { Vault } from '@keelson/db/crypto';
import { startTestDatabase, type TestDatabase } from '@keelson/db/testing';
import { FakeGitHub, FakeLightsail } from '@keelson/integrations';
import { eq } from 'drizzle-orm';
import sodium from 'libsodium-wrappers';
import { buildRegistry } from './catalog';
import { Engine } from './engine/engine';
import { createRun, type StepSpec } from './engine/runs';
import { SshExecutor } from './ssh/executor';
import type { SshContainer } from './testing';

export interface OpsHarness {
  t: TestDatabase;
  vault: Vault;
  engine: Engine;
  workspaceId: string;
  migrationId: string;
  planId: string;
  serverIds: Record<string, string>;
  lightsail: FakeLightsail;
  github: FakeGitHub;
  /** Creates and executes a run of the given steps (roles: source/target by server name). */
  run: (
    title: string,
    steps: StepSpec[],
    seedState?: Record<string, unknown>,
  ) => Promise<{ id: string; state: string }>;
  approveIndividually: (stepKeys: string[]) => Promise<void>;
  stop: () => Promise<void>;
}

export async function startOpsHarness(
  boxes: Record<string, SshContainer>,
  roles: { source: string; target: string },
): Promise<OpsHarness> {
  await sodium.ready;
  const t = await startTestDatabase();
  const vault = await Vault.create(sodium.crypto_secretbox_keygen());
  const executor = new SshExecutor();
  const [ws] = await t.db
    .insert(workspaces)
    .values({
      name: 'Ops',
      slug: 'ops',
      settings: { remoteAllowlist: [...new Set(Object.values(boxes).map((b) => b.host))] },
    })
    .returning();
  const workspaceId = ws!.id;
  const serverIds: Record<string, string> = {};
  for (const [name, box] of Object.entries(boxes)) {
    const [key] = await t.db
      .insert(sshKeys)
      .values({
        workspaceId,
        name: `${name}-key`,
        publicKey: box.publicKey,
        privateKeyEnc: await vault.encrypt(box.privateKey),
        fingerprint: 'x',
        keyType: 'ssh-ed25519',
      })
      .returning();
    const hk = await executor.scanHostKey(box.host, box.port);
    const [s] = await t.db
      .insert(servers)
      .values({
        workspaceId,
        name,
        host: box.host,
        port: box.port,
        sshUser: box.user,
        sshKeyId: key!.id,
        hostKeyFingerprint: hk.fingerprint,
        hostKey: hk.publicKey,
        hostKeyType: hk.keyType,
        hostKeyPinnedAt: new Date(),
      })
      .returning();
    serverIds[name] = s!.id;
  }
  const [m] = await t.db
    .insert(migrations)
    .values({
      workspaceId,
      name: 'test',
      sourceServerId: serverIds[roles.source]!,
      targetServerId: serverIds[roles.target]!,
    })
    .returning();
  const [plan] = await t.db
    .insert(plans)
    .values({ workspaceId, migrationId: m!.id, version: 1, steps: [], status: 'approved' })
    .returning();
  await t.db.insert(approvals).values({
    workspaceId,
    planId: plan!.id,
    planVersion: 1,
    tier: 'additive',
    decision: 'approved',
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const lightsail = new FakeLightsail();
  const github = new FakeGitHub();
  const registry = buildRegistry();
  const engine = new Engine(
    {
      db: t.db,
      vault,
      executorFor: () => executor,
      lightsail: async () => lightsail,
      github: async () => github,
      allowRemote: true,
    },
    registry,
  );
  return {
    t,
    vault,
    engine,
    workspaceId,
    migrationId: m!.id,
    planId: plan!.id,
    serverIds,
    lightsail,
    github,
    run: async (title, steps, seedState) => {
      const id = await createRun(t.db, registry, {
        workspaceId,
        kind: 'workflow',
        title,
        createdBy: null,
        steps,
        migrationId: m!.id,
        planId: plan!.id,
        planVersion: 1,
      });
      if (seedState)
        await t.db
          .update(runs)
          .set({ summary: { state: seedState } })
          .where(eq(runs.id, id));
      return { id, state: await engine.executeRun(id) };
    },
    approveIndividually: async (stepKeys) => {
      for (const k of stepKeys) {
        await t.db.insert(approvals).values({
          workspaceId,
          planId: plan!.id,
          planVersion: 1,
          stepKey: k,
          tier: 'destructive',
          decision: 'approved',
          expiresAt: new Date(Date.now() + 86_400_000),
        });
      }
    },
    stop: () => t.stop(),
  };
}
