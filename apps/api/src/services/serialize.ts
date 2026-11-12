import type { auditEvents, findings, servers, sshKeys } from '@keelson/db';
import type { AuditEvent, Finding, Server, SshKey } from '@keelson/shared';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function serializeServer(s: typeof servers.$inferSelect, openFindings = 0): Server {
  return {
    id: s.id,
    name: s.name,
    provider: s.provider,
    region: s.region,
    availabilityZone: s.availabilityZone,
    instanceName: s.instanceName,
    blueprint: s.blueprint,
    bundle: s.bundle,
    publicIp: s.publicIp,
    staticIpName: s.staticIpName,
    osFamily: s.osFamily,
    host: s.host,
    port: s.port,
    sshUser: s.sshUser,
    sshKeyId: s.sshKeyId,
    hostKeyType: s.hostKeyType,
    hostKeyFingerprint: s.hostKeyFingerprint,
    hostKeyPinnedAt: iso(s.hostKeyPinnedAt),
    tags: s.tags,
    status: s.status,
    phpVersion: s.phpVersion,
    policyStatus: s.policyStatus,
    lastDiscoveryAt: iso(s.lastDiscoveryAt),
    openFindings,
    createdAt: s.createdAt.toISOString(),
  };
}

export function serializeSshKey(k: typeof sshKeys.$inferSelect): SshKey {
  return {
    id: k.id,
    name: k.name,
    publicKey: k.publicKey,
    fingerprint: k.fingerprint,
    keyType: k.keyType,
    createdAt: k.createdAt.toISOString(),
  };
}

export function serializeAudit(e: typeof auditEvents.$inferSelect): AuditEvent {
  return {
    id: e.id,
    actorLabel: e.actorLabel,
    action: e.action,
    targetType: e.targetType,
    targetId: e.targetId,
    metadata: e.metadata,
    ip: e.ip,
    at: e.at.toISOString(),
  };
}

export function serializeFinding(
  f: typeof findings.$inferSelect,
  serverName?: string | null,
): Finding {
  return {
    id: f.id,
    serverId: f.serverId,
    serverName: serverName ?? null,
    migrationId: f.migrationId,
    source: f.source,
    rule: f.rule,
    severity: f.severity,
    title: f.title,
    message: f.message,
    evidence: f.evidence,
    status: f.status,
    blocking: f.blocking,
    createdAt: f.createdAt.toISOString(),
  };
}
