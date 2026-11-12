/**
 * Demo workspace (Part C.2): a fake fleet with findings, connections and history, used for
 * evaluation, sales demos and the E2E suite. Later phases extend it through `demoExtensions`.
 */
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Vault } from '../crypto';
import type { Db } from '../index';
import {
  auditEvents,
  connections,
  findings,
  memberships,
  servers,
  sshKeys,
  users,
  workspaces,
} from '../schema';

export interface DemoContext {
  db: Db;
  vault: Vault;
  workspaceId: string;
  ownerId: string;
  serverIds: Record<string, string>;
}

/** Hooks registered by later phases (discoveries, profiles, migrations, approvals, runs). */
export const demoExtensions: ((ctx: DemoContext) => Promise<void>)[] = [];

const DEMO_PUBLIC_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoKeyForKeelsonDemoWorkspaceOnlyNotRealAAAA demo';

const demoServers = [
  {
    name: 'sekela-staging-bitnami',
    host: '35.158.230.232',
    publicIp: '35.158.230.232',
    sshUser: 'bitnami',
    region: 'eu-central-1',
    availabilityZone: 'eu-central-1a',
    instanceName: 'sekela-staging-bitnami',
    blueprint: 'nginx_1_23 (Bitnami)',
    bundle: 'nano_3_0',
    staticIpName: 'sekela-staging-ip',
    osFamily: 'debian',
    status: 'blocked' as const,
    phpVersion: '8.1.18',
    policyStatus: 'non_compliant',
    tags: ['sekela', 'staging', 'bitnami'],
    discoveredHoursAgo: 3,
  },
  {
    name: 'sekela-production-bitnami',
    host: '3.77.248.246',
    publicIp: '3.77.248.246',
    sshUser: 'bitnami',
    region: 'eu-central-1',
    availabilityZone: 'eu-central-1a',
    instanceName: 'sekela-production-bitnami',
    blueprint: 'nginx_1_23 (Bitnami)',
    bundle: 'micro_3_0',
    staticIpName: 'sekela-production-ip',
    osFamily: 'debian',
    status: 'blocked' as const,
    phpVersion: '8.1.18',
    policyStatus: 'non_compliant',
    tags: ['sekela', 'production', 'bitnami'],
    discoveredHoursAgo: 26,
  },
  {
    name: 'sekela-staging',
    host: '3.120.0.10',
    publicIp: '3.120.0.10',
    sshUser: 'deploy',
    region: 'eu-central-1',
    availabilityZone: 'eu-central-1a',
    instanceName: 'sekela-staging',
    blueprint: 'nginx',
    bundle: 'small_3_0',
    staticIpName: null,
    osFamily: 'ubuntu',
    status: 'healthy' as const,
    phpVersion: '8.3.36',
    policyStatus: 'compliant',
    tags: ['sekela', 'staging'],
    discoveredHoursAgo: 1,
  },
  {
    name: 'marketing-site',
    host: '18.196.44.21',
    publicIp: '18.196.44.21',
    sshUser: 'ubuntu',
    region: 'eu-central-1',
    availabilityZone: 'eu-central-1b',
    instanceName: 'marketing-site',
    blueprint: 'ubuntu_24_04',
    bundle: 'micro_3_0',
    staticIpName: null,
    osFamily: 'ubuntu',
    status: 'healthy' as const,
    phpVersion: '8.4.27',
    policyStatus: 'compliant',
    tags: ['marketing'],
    discoveredHoursAgo: 20,
  },
  {
    name: 'reports-worker',
    host: '52.59.10.77',
    publicIp: '52.59.10.77',
    sshUser: 'ubuntu',
    region: 'eu-central-1',
    availabilityZone: 'eu-central-1a',
    instanceName: 'reports-worker',
    blueprint: 'ubuntu_22_04',
    bundle: 'small_3_0',
    staticIpName: null,
    osFamily: 'ubuntu',
    status: 'attention' as const,
    phpVersion: '8.3.35',
    policyStatus: 'non_compliant',
    tags: ['internal'],
    discoveredHoursAgo: 30,
  },
  {
    name: 'legacy-crm',
    host: '3.66.12.9',
    publicIp: '3.66.12.9',
    sshUser: 'bitnami',
    region: 'eu-central-1',
    availabilityZone: 'eu-central-1c',
    instanceName: 'legacy-crm',
    blueprint: 'lamp_8_1 (Bitnami)',
    bundle: 'nano_3_0',
    staticIpName: null,
    osFamily: null,
    status: 'unknown' as const,
    phpVersion: null,
    policyStatus: 'unknown',
    tags: ['internal'],
    discoveredHoursAgo: null,
  },
];

function fakeFingerprint(name: string): string {
  return `SHA256:${createHash('sha256').update(`demo-host-key-${name}`).digest('base64').replace(/=+$/, '')}`;
}

export interface SeedDemoOptions {
  /** Seed into an existing workspace (wizard "Create demo data"); otherwise create one. */
  workspaceId?: string;
  ownerId?: string;
  owner?: { email: string; name: string; passwordHash: string };
}

export async function seedDemoWorkspace(
  db: Db,
  vault: Vault,
  opts: SeedDemoOptions = {},
): Promise<DemoContext> {
  let workspaceId = opts.workspaceId;
  let ownerId = opts.ownerId;
  if (!workspaceId) {
    const [ws] = await db
      .insert(workspaces)
      .values({ name: 'Demo', slug: `demo-${Date.now().toString(36)}`, isDemo: true })
      .returning();
    workspaceId = ws!.id;
  } else {
    await db.update(workspaces).set({ isDemo: true }).where(eq(workspaces.id, workspaceId));
  }
  if (!ownerId) {
    if (!opts.owner) throw new Error('seedDemoWorkspace needs ownerId or owner');
    const [u] = await db.insert(users).values(opts.owner).returning();
    ownerId = u!.id;
    await db.insert(memberships).values({ workspaceId, userId: ownerId, role: 'owner' });
  }

  const [key] = await db
    .insert(sshKeys)
    .values({
      workspaceId,
      name: 'lightsail-default-eu-central-1',
      publicKey: DEMO_PUBLIC_KEY,
      privateKeyEnc: await vault.encrypt('demo workspace: no real private key'),
      fingerprint: fakeFingerprint('demo-key'),
      keyType: 'ssh-ed25519',
    })
    .returning();

  const serverIds: Record<string, string> = {};
  const now = Date.now();
  for (const s of demoServers) {
    const { discoveredHoursAgo, ...rest } = s;
    const [row] = await db
      .insert(servers)
      .values({
        ...rest,
        workspaceId,
        sshKeyId: key!.id,
        hostKeyType: 'ssh-ed25519',
        hostKey: `ssh-ed25519 ${Buffer.from(`demo-${s.name}`).toString('base64')}`,
        hostKeyFingerprint: fakeFingerprint(s.name),
        hostKeyPinnedAt: new Date(now - 7 * 86_400_000),
        lastDiscoveryAt:
          discoveredHoursAgo === null ? null : new Date(now - discoveredHoursAgo * 3_600_000),
      })
      .returning();
    serverIds[s.name] = row!.id;
  }

  for (const kind of ['aws', 'github', 'slack'] as const) {
    await db.insert(connections).values({
      workspaceId,
      kind,
      name: kind === 'aws' ? 'AWS Lightsail' : kind === 'github' ? 'GitHub' : 'Slack',
      config:
        kind === 'aws'
          ? { region: 'eu-central-1', accessKeyIdSuffix: 'DEMO' }
          : kind === 'github'
            ? { repos: ['Support-Education/sekela_backend'] }
            : { channel: '#devops' },
      credentialsEnc: await vault.encrypt(JSON.stringify({ demo: true })),
      status: 'connected',
      lastTestedAt: new Date(now - 3_600_000),
      lastTestMessage: 'Demo connection (fake integration).',
    });
  }

  const ctx: DemoContext = { db, vault, workspaceId, ownerId, serverIds };
  await seedBaselineFindings(ctx);
  for (const ext of demoExtensions) await ext(ctx);

  await db.insert(auditEvents).values({
    workspaceId,
    actorId: ownerId,
    actorLabel: 'demo',
    action: 'demo.seeded',
    metadata: { servers: demoServers.length },
  });
  return ctx;
}

/** Findings for servers whose discovery is not modelled in detail (the Sekela ones come from analyzers). */
async function seedBaselineFindings(ctx: DemoContext): Promise<void> {
  const rows = [
    {
      server: 'reports-worker',
      source: 'php-policy',
      rule: 'php.below_patch_floor',
      severity: 'critical' as const,
      title: 'PHP 8.3.35 is below the security floor',
      message:
        'PHP 8.3 must be at least 8.3.36 (fixes CVE-2026-109618 and CVE-2026-109619). Update php8.3 from ppa:ondrej/php and restart PHP-FPM.',
      blocking: true,
    },
    {
      server: 'legacy-crm',
      source: 'discovery',
      rule: 'discovery.never_run',
      severity: 'medium' as const,
      title: 'Never discovered',
      message:
        'Keelson has not read this server yet, so its PHP version and drift are unknown. Run discovery.',
      blocking: false,
    },
    {
      server: 'marketing-site',
      source: 'drift',
      rule: 'drift.ssh_known_hosts_empty',
      severity: 'low' as const,
      title: 'Deploy workflow has an empty known_hosts',
      message:
        'The deploy job connects without a pinned host key. Add the known_hosts line Keelson shows on the server page.',
      blocking: false,
    },
  ];
  for (const r of rows) {
    const serverId = ctx.serverIds[r.server];
    if (!serverId) continue;
    await ctx.db.insert(findings).values({
      workspaceId: ctx.workspaceId,
      serverId,
      source: r.source,
      rule: r.rule,
      severity: r.severity,
      title: r.title,
      message: r.message,
      blocking: r.blocking,
    });
  }
}
