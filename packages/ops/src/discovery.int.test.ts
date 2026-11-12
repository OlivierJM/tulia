import { discoveries, findings, servers, sshKeys, workspaces } from '@keelson/db';
import { Vault } from '@keelson/db/crypto';
import { startTestDatabase, type TestDatabase } from '@keelson/db/testing';
import type { DiscoveryData } from '@keelson/shared';
import { eq, sql } from 'drizzle-orm';
import sodium from 'libsodium-wrappers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildRegistry, discoverySteps } from './catalog';
import { Engine } from './engine/engine';
import { createRun } from './engine/runs';
import { SshExecutor } from './ssh/executor';
import { type SshContainer, startSshContainer } from './testing';

/** Secret values planted in the Bitnami fixture; none may appear in Keelson's stored data. */
const FIXTURE_SECRETS = [
  'fixture-db-password-9f8e7d',
  'fixture-gmail-app-password',
  'fixture-jwt-secret-value-0123456789',
  'Zml4dHVyZS1hcHAta2V5LXNob3VsZC1uZXZlci1sZWFrIQ==',
  'noreply@sekela.app',
];

let t: TestDatabase;
let box: SshContainer;
let serverId: string;
let workspaceId: string;
let runId: string;
const registry = buildRegistry();
const logs: string[] = [];

beforeAll(async () => {
  await sodium.ready;
  [t, box] = await Promise.all([startTestDatabase(), startSshContainer('bitnami-source')]);
  const vault = await Vault.create(sodium.crypto_secretbox_keygen());
  const [ws] = await t.db
    .insert(workspaces)
    .values({ name: 'Sekela', slug: 'sekela', settings: { remoteAllowlist: [box.host] } })
    .returning();
  workspaceId = ws!.id;
  const [key] = await t.db
    .insert(sshKeys)
    .values({
      workspaceId,
      name: 'lightsail-default',
      publicKey: box.publicKey,
      privateKeyEnc: await vault.encrypt(box.privateKey),
      fingerprint: 'x',
      keyType: 'ssh-ed25519',
    })
    .returning();
  const executor = new SshExecutor();
  const hostKey = await executor.scanHostKey(box.host, box.port);
  const [srv] = await t.db
    .insert(servers)
    .values({
      workspaceId,
      name: 'sekela-staging-bitnami',
      host: box.host,
      port: box.port,
      sshUser: 'bitnami',
      sshKeyId: key!.id,
      hostKeyFingerprint: hostKey.fingerprint,
      hostKeyPinnedAt: new Date(),
    })
    .returning();
  serverId = srv!.id;
  const engine = new Engine(
    {
      db: t.db,
      vault,
      executorFor: () => executor,
      lightsail: async () => null,
      github: async () => null,
      allowRemote: true,
      logger: {
        info: (o, m) => logs.push(`${m} ${JSON.stringify(o)}`),
        error: (o, m) => logs.push(`${m} ${JSON.stringify(o)}`),
      },
    },
    registry,
  );
  runId = await createRun(t.db, registry, {
    workspaceId,
    kind: 'operation',
    title: 'Run discovery',
    createdBy: null,
    steps: discoverySteps.map((op) => ({
      stepKey: op,
      operationId: op,
      serverId,
      input:
        op === 'SCAN_DRIFT'
          ? {}
          : { baseDirectory: '/opt/bitnami/nginx/html', phpExecutable: 'php' },
    })),
  });
  const state = await engine.executeRun(runId);
  if (state !== 'succeeded') throw new Error(`discovery run ended ${state}`);
}, 900_000);

afterAll(async () => {
  await Promise.all([t?.stop(), box?.stop()]);
});

describe('discovery of the Bitnami source (Phase 2 acceptance)', () => {
  it('stores one discovery with the release layout, PHP 8.1, MariaDB and the scheduler', async () => {
    const rows = await t.db.select().from(discoveries).where(eq(discoveries.serverId, serverId));
    expect(rows).toHaveLength(1);
    const d = rows[0]!.data as unknown as DiscoveryData;
    expect(d.app.layout).toBe('releases');
    expect(d.app.currentRelease).toBe('1113');
    expect(d.app.releaseNaming).toBe('numeric');
    expect(d.php.version).toMatch(/^8\.1\./);
    expect(d.php.fpm.user).toBe('daemon');
    expect(d.database.engine).toBe('mariadb');
    expect(d.database.database).toBe('sekela');
    expect(d.pipeline.crontabs.bitnami?.join('\n')).toContain('schedule:run');
    expect(d.app.schedule.length).toBeGreaterThan(0);
    const [srv] = await t.db.select().from(servers).where(eq(servers.id, serverId));
    expect(srv!.phpVersion).toMatch(/^8\.1\./);
    expect(srv!.osFamily).toBe('debian');
    expect(srv!.status).toBe('blocked');
  });

  it('raises the drift findings the plan lists', async () => {
    const rows = await t.db.select().from(findings).where(eq(findings.serverId, serverId));
    const rules = rows.map((r) => r.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        'drift.bitnami_path',
        'drift.chmod_777',
        'drift.strict_host_key_checking',
        'drift.app_debug',
        'drift.db_root_user',
      ]),
    );
  });

  it('never stores a fixture secret anywhere in the database', async () => {
    const tables = await t.db.execute<{ tablename: string }>(
      sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    );
    let dump = '';
    for (const { tablename } of tables.rows) {
      const rows = await t.db.execute(sql.raw(`SELECT * FROM "${tablename}"`));
      dump += JSON.stringify(rows.rows);
    }
    expect(dump.length).toBeGreaterThan(10_000);
    for (const s of FIXTURE_SECRETS) expect(dump, `found ${s}`).not.toContain(s);
    for (const s of FIXTURE_SECRETS) expect(logs.join('\n')).not.toContain(s);
  });
});
