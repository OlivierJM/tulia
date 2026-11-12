/**
 * Turns discovery output into stored state: a sanitized discovery record, server facts, drift
 * findings and the server's status. Shared by the DISCOVER_* operations and report upload.
 */
import { createHash } from 'node:crypto';
import { loadDriftRules, parseDiscoveryReport, scanDrift } from '@keelson/analyzers';
import { type Db, discoveries, findings, servers } from '@keelson/db';
import type { DiscoveryData, Severity } from '@keelson/shared';
import { and, desc, eq, inArray, max } from 'drizzle-orm';
import { readPolicy } from './policies';
import { Redactor } from './redact';

export interface PersistDiscoveryInput {
  workspaceId: string;
  serverId: string;
  report: string;
  source: 'ssh' | 'upload';
  runId?: string | null;
  actorId?: string | null;
}

/** Saves (or, within one run, extends) the discovery record and refreshes facts and findings. */
export async function persistDiscovery(
  db: Db,
  input: PersistDiscoveryInput,
): Promise<{ discoveryId: string; data: DiscoveryData }> {
  const clean = new Redactor().redact(input.report);
  const data = parseDiscoveryReport(clean);
  const sha = createHash('sha256').update(clean).digest('hex');

  let discoveryId: string;
  const [existing] = input.runId
    ? await db
        .select()
        .from(discoveries)
        .where(and(eq(discoveries.serverId, input.serverId), eq(discoveries.runId, input.runId)))
    : [];
  if (existing) {
    await db
      .update(discoveries)
      .set({ data: data as unknown as Record<string, unknown>, reportSha256: sha })
      .where(eq(discoveries.id, existing.id));
    discoveryId = existing.id;
  } else {
    const [v] = await db
      .select({ v: max(discoveries.version) })
      .from(discoveries)
      .where(eq(discoveries.serverId, input.serverId));
    const [row] = await db
      .insert(discoveries)
      .values({
        workspaceId: input.workspaceId,
        serverId: input.serverId,
        version: (v?.v ?? 0) + 1,
        source: input.source,
        data: data as unknown as Record<string, unknown>,
        reportSha256: sha,
        runId: input.runId ?? null,
        createdBy: input.actorId ?? null,
      })
      .returning();
    discoveryId = row!.id;
  }

  await db
    .update(servers)
    .set({
      lastDiscoveryAt: new Date(),
      ...(data.php.version ? { phpVersion: data.php.version } : {}),
      ...(data.system.osId ? { osFamily: data.system.osId } : {}),
    })
    .where(eq(servers.id, input.serverId));
  return { discoveryId, data };
}

export async function latestDiscovery(db: Db, serverId: string) {
  const [row] = await db
    .select()
    .from(discoveries)
    .where(eq(discoveries.serverId, serverId))
    .orderBy(desc(discoveries.version))
    .limit(1);
  return row ?? null;
}

export interface NewFinding {
  rule: string;
  title: string;
  severity: Severity;
  message: string;
  blocking?: boolean;
  evidence?: Record<string, unknown>;
}

/**
 * Replaces the open findings of one source for a server: new ones are added, ones that no longer
 * apply are resolved, unchanged ones stay (so acceptance decisions survive re-scans).
 */
export async function syncFindings(
  db: Db,
  scope: {
    workspaceId: string;
    serverId: string | null;
    migrationId?: string | null;
    source: string;
    discoveryId?: string | null;
  },
  found: NewFinding[],
): Promise<{ added: number; resolved: number }> {
  const where = [eq(findings.workspaceId, scope.workspaceId), eq(findings.source, scope.source)];
  if (scope.serverId) where.push(eq(findings.serverId, scope.serverId));
  if (scope.migrationId) where.push(eq(findings.migrationId, scope.migrationId));
  const current = await db
    .select()
    .from(findings)
    .where(and(...where, inArray(findings.status, ['open', 'accepted'])));
  const byRule = new Map(current.map((f) => [f.rule, f]));
  let added = 0;
  for (const f of found) {
    const prev = byRule.get(f.rule);
    if (prev) {
      byRule.delete(f.rule);
      await db
        .update(findings)
        .set({
          message: f.message,
          title: f.title,
          severity: f.severity,
          evidence: f.evidence ?? {},
          blocking: f.blocking ?? false,
          discoveryId: scope.discoveryId ?? prev.discoveryId,
        })
        .where(eq(findings.id, prev.id));
      continue;
    }
    added += 1;
    await db.insert(findings).values({
      workspaceId: scope.workspaceId,
      serverId: scope.serverId,
      migrationId: scope.migrationId ?? null,
      discoveryId: scope.discoveryId ?? null,
      source: scope.source,
      rule: f.rule,
      severity: f.severity,
      title: f.title,
      message: f.message,
      evidence: f.evidence ?? {},
      blocking: f.blocking ?? false,
    });
  }
  const stale = [...byRule.values()].map((f) => f.id);
  if (stale.length)
    await db.update(findings).set({ status: 'resolved' }).where(inArray(findings.id, stale));
  return { added, resolved: stale.length };
}

/** Status = worst open finding: critical/high → blocked, medium → attention, otherwise healthy. */
export async function recomputeServerStatus(db: Db, serverId: string): Promise<void> {
  const [srv] = await db.select().from(servers).where(eq(servers.id, serverId));
  if (!srv) return;
  if (!srv.lastDiscoveryAt) {
    await db.update(servers).set({ status: 'unknown' }).where(eq(servers.id, serverId));
    return;
  }
  const open = await db
    .select({ severity: findings.severity })
    .from(findings)
    .where(and(eq(findings.serverId, serverId), eq(findings.status, 'open')));
  const sev = new Set(open.map((o) => o.severity));
  const status =
    sev.has('critical') || sev.has('high')
      ? 'blocked'
      : sev.has('medium')
        ? 'attention'
        : 'healthy';
  await db.update(servers).set({ status }).where(eq(servers.id, serverId));
}

/** Runs the drift rules over a discovery and stores the findings. */
export async function runDriftScan(
  db: Db,
  input: {
    workspaceId: string;
    serverId: string;
    discoveryId: string;
    data: DiscoveryData;
    workflows?: { file: string; content: string }[];
    sudoAllowlist?: string[];
  },
) {
  const rules = loadDriftRules(readPolicy('drift-rules.yaml'));
  const found = scanDrift(input.data, rules, {
    ...(input.workflows ? { workflows: input.workflows } : {}),
    ...(input.sudoAllowlist ? { sudoAllowlist: input.sudoAllowlist } : {}),
  });
  const result = await syncFindings(
    db,
    {
      workspaceId: input.workspaceId,
      serverId: input.serverId,
      source: 'drift',
      discoveryId: input.discoveryId,
    },
    found.map((f) => ({
      rule: f.rule,
      title: f.title,
      severity: f.severity,
      blocking: f.blocking,
      message: `${f.message} ${f.fix}`,
      evidence: { items: f.evidence, fix: f.fix },
    })),
  );
  await recomputeServerStatus(db, input.serverId);
  return { findings: found, ...result };
}
