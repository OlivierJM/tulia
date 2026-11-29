import {
  type ComposerFacts,
  chooseTargetPhp,
  evaluatePhpVersion,
  loadPhpPolicy,
  missingExtensions,
  phpBranchVerdicts,
} from '@tulia/analyzers';
import { servers } from '@tulia/db';
import type { DiscoveryData } from '@tulia/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { latestDiscovery, recomputeServerStatus, syncFindings } from '../discovery';
import { readPolicy } from '../policies';
import { type AnyOperation, defineOperation } from './types';

export function phpPolicy() {
  return loadPhpPolicy(readPolicy('php.yaml'));
}

export const CHECK_PHP_POLICY = defineOperation({
  id: 'CHECK_PHP_POLICY',
  title: 'Check PHP security policy',
  description:
    "Compares the installed PHP version with the security policy: an allowed, supported branch at or above its patch floor, and a branch the app's Laravel version supports. A version that cannot be compared counts as below the floor.",
  tier: 'read',
  kind: 'local',
  input: z.object({ failIfNonCompliant: z.boolean().default(false) }),
  output: z.object({
    compliant: z.boolean(),
    status: z.string(),
    version: z.string().nullable(),
    floor: z.string().nullable(),
    reason: z.string(),
  }),
  timeoutMs: 30_000,
  allowedPaths: [],
  privilege: 'user',
  idempotencyKey: (_i, s) => `php-policy:${s?.id}`,
  execute: async (input, ctx) => {
    if (!ctx.server) throw new Error('CHECK_PHP_POLICY needs a server');
    const [fresh] = await ctx.db.select().from(servers).where(eq(servers.id, ctx.server.id));
    const disc = await latestDiscovery(ctx.db, ctx.server.id);
    const verdict = evaluatePhpVersion(fresh?.phpVersion ?? null, phpPolicy(), {
      laravelVersion: (disc?.data as DiscoveryData | undefined)?.app?.laravelVersion ?? null,
    });
    ctx.log(verdict.reason);
    if (input.failIfNonCompliant && !verdict.compliant) throw new Error(verdict.reason);
    return {
      output: {
        compliant: verdict.compliant,
        status: verdict.status,
        version: verdict.version,
        floor: verdict.floor,
        reason: verdict.reason,
      },
      changes: [],
    };
  },
  persist: async (out, _i, ctx) => {
    const server = ctx.server!;
    const before = server.policyStatus;
    const policyStatus = out.compliant ? 'compliant' : 'non_compliant';
    await ctx.db.update(servers).set({ policyStatus }).where(eq(servers.id, server.id));
    await syncFindings(
      ctx.db,
      { workspaceId: ctx.workspaceId, serverId: server.id, source: 'php-policy' },
      out.compliant
        ? []
        : [
            {
              rule: `php.${out.status}`,
              title: !out.version
                ? 'PHP version unknown'
                : out.status === 'framework_unsupported'
                  ? `PHP ${out.version} is not supported by the app's Laravel version`
                  : `PHP ${out.version} does not meet the security policy`,
              severity:
                out.status === 'unknown' || out.status === 'framework_unsupported'
                  ? 'high'
                  : 'critical',
              message: out.reason,
              evidence: { version: out.version, floor: out.floor },
            },
          ],
    );
    await recomputeServerStatus(ctx.db, server.id);
    if (!out.compliant && before !== 'non_compliant') {
      await ctx.notify({
        event: 'policy.non_compliant',
        title: `${server.name} is below the PHP security policy`,
        body: out.reason,
        link: `/fleet/${server.id}`,
        severity: 'critical',
      });
    }
  },
});

export const CHECK_COMPATIBILITY = defineOperation({
  id: 'CHECK_COMPATIBILITY',
  title: 'Check compatibility',
  description:
    "Checks the app's Composer constraints (composer.json, composer.lock and config.platform) against the PHP branch for the new server, and the extensions packages need against the profile of the new serverile.",
  tier: 'read',
  kind: 'local',
  input: z.object({
    targetPhp: z.string().regex(/^\d+\.\d+$/),
    extensions: z.array(z.string().regex(/^[a-z0-9_]+$/)).default([]),
    migrationId: z.uuid().optional(),
  }),
  output: z.object({
    compatible: z.boolean(),
    recommended: z.string().nullable(),
    reasons: z.array(z.string()),
    missingExtensions: z.array(z.string()),
  }),
  timeoutMs: 30_000,
  allowedPaths: [],
  privilege: 'user',
  idempotencyKey: (i, s) => `compat:${s?.id}:${i.targetPhp}`,
  execute: async (input, ctx) => {
    if (!ctx.server) throw new Error('CHECK_COMPATIBILITY needs the old server');
    const d = await latestDiscovery(ctx.db, ctx.server.id);
    if (!d) throw new Error('Scan the old server first.');
    const data = d.data as unknown as DiscoveryData;
    const facts: ComposerFacts = data.app.composer;
    const policy = phpPolicy();
    const choice = chooseTargetPhp(facts, policy);
    const verdict = phpBranchVerdicts(facts, [input.targetPhp])[0]!;
    const frameworkBlock = choice.rejected.find((r) => r.branch === input.targetPhp);
    const missing = input.extensions.length ? missingExtensions(facts, input.extensions) : [];
    for (const r of choice.reasons) ctx.log(r);
    const findings = [];
    if (!verdict.allowed || frameworkBlock) {
      findings.push({
        rule: 'compat.php_branch',
        title: `The app does not support PHP ${input.targetPhp}`,
        severity: 'critical' as const,
        blocking: true,
        message: `${frameworkBlock?.why ?? verdict.blockers.map((b) => `${b.package} requires ${b.constraint}`).join('; ')}. ${choice.branch ? `Choose PHP ${choice.branch}.` : ''}`,
        evidence: { targetPhp: input.targetPhp, blockers: verdict.blockers },
      });
    }
    for (const m of missing) {
      findings.push({
        rule: `compat.extension.${m.ext}`,
        title: `The new server's profile lacks ${m.ext}`,
        severity: 'high' as const,
        blocking: true,
        message: `${m.neededBy.join(', ')} need ${m.ext}. Add "${m.package}" to the profile's extensions.`,
        evidence: { ext: m.ext, package: m.package, neededBy: m.neededBy },
      });
    }
    if (facts.platformPhp && !facts.platformPhp.startsWith(input.targetPhp)) {
      findings.push({
        rule: 'compat.platform_php',
        title: `config.platform.php is ${facts.platformPhp}`,
        severity: 'medium' as const,
        blocking: false,
        message: `Composer resolves dependencies as if PHP were ${facts.platformPhp}. The deploy script updates raise it to ${input.targetPhp}; merge that change only when the new server is ready.`,
        evidence: { platformPhp: facts.platformPhp },
      });
    }
    await syncFindings(
      ctx.db,
      {
        workspaceId: ctx.workspaceId,
        serverId: ctx.server.id,
        migrationId: input.migrationId ?? null,
        source: 'compatibility',
      },
      findings,
    );
    await recomputeServerStatus(ctx.db, ctx.server.id);
    return {
      output: {
        compatible: verdict.allowed && !frameworkBlock && missing.length === 0,
        recommended: choice.branch,
        reasons: choice.reasons,
        missingExtensions: missing.map((m) => m.ext),
      },
      changes: [],
    };
  },
});

export const policyOperations: AnyOperation[] = [CHECK_PHP_POLICY, CHECK_COMPATIBILITY];
