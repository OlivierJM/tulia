import { z } from 'zod';
import { latestDiscovery, persistDiscovery, runDriftScan } from '../discovery';
import { type AnyOperation, defineOperation, type OpContext } from './types';

const pathSchema = z
  .string()
  .regex(
    /^\/[A-Za-z0-9._/-]*$/,
    'Use an absolute path with letters, numbers, dots, dashes and slashes.',
  )
  .refine((p) => !p.includes('..'), 'The path cannot contain "..".');
const binSchema = z.string().regex(/^[A-Za-z0-9._/-]+$/);

export const discoverInput = z.object({
  baseDirectory: pathSchema.default('/opt/bitnami/nginx/html'),
  phpExecutable: binSchema.default('php'),
});

const discoverOutput = z.object({ sections: z.array(z.string()), bytes: z.number() });

/** Reports are stored in run state so the four DISCOVER_* steps of one run build one discovery. */
async function persistPart(op: string, stdout: string, ctx: OpContext) {
  const parts = (ctx.runState.discoveryParts as Record<string, string> | undefined) ?? {};
  parts[op] = ctx.redactor.redact(stdout);
  ctx.runState.discoveryParts = parts;
  const { discoveryId } = await persistDiscovery(ctx.db, {
    workspaceId: ctx.workspaceId,
    serverId: ctx.server!.id,
    report: Object.values(parts).join('\n'),
    source: 'ssh',
    runId: ctx.runId,
    actorId: ctx.actorId,
  });
  ctx.runState.discoveryId = discoveryId;
}

function discoverOp(id: string, script: string, title: string, description: string) {
  return defineOperation({
    id,
    title,
    description,
    tier: 'read',
    kind: 'ssh',
    script,
    input: discoverInput,
    output: discoverOutput,
    timeoutMs: 300_000,
    allowedPaths: [],
    privilege: 'root',
    retries: 1,
    idempotencyKey: (i, s) => `${id}:${s?.id}:${i.baseDirectory}`,
    args: (i) => [i.baseDirectory, i.phpExecutable],
    parse: async (stdout, _i, ctx) => {
      await persistPart(id, stdout, ctx);
      const sections = [...stdout.matchAll(/^={10,} (\d+[a-z]?)\./gm)].map((m) => m[1]!);
      return { sections, bytes: stdout.length };
    },
  });
}

export const DISCOVER_SERVER = discoverOp(
  'DISCOVER_SERVER',
  'discover-server.sh',
  'Discover server',
  'Reads the operating system, CPU, memory and disk, users and groups, running services, listening ports, firewall and SSH settings. Changes nothing.',
);
export const DISCOVER_RUNTIME = discoverOp(
  'DISCOVER_RUNTIME',
  'discover-runtime.sh',
  'Discover runtime',
  'Reads PHP versions, extensions, ini values and FPM pools; the Nginx configuration (sanitized); TLS certificates; and the database engine and sizes. Changes nothing.',
);
export const DISCOVER_APP = discoverOp(
  'DISCOVER_APP',
  'discover-app.sh',
  'Discover app',
  'Reads the release layout, Laravel and Composer facts, .env key names (values only for a short non-secret allowlist), the scheduler and storage sizes. Changes nothing.',
);
export const DISCOVER_PIPELINE = discoverOp(
  'DISCOVER_PIPELINE',
  'discover-pipeline.sh',
  'Discover deploy pipeline',
  'Reads the deploy hooks shipped with the current release (content and hash), cron, Supervisor, sudoers and authorized key fingerprints. Changes nothing.',
);

export const SCAN_DRIFT = defineOperation({
  id: 'SCAN_DRIFT',
  title: 'Scan for drift',
  description:
    'Checks the latest discovery against the drift rules: Bitnami paths, disabled host key checking, chmod 777, sudo outside the allowlist, APP_DEBUG, duplicate .env keys, a root database user and more. Reports .env key names only.',
  tier: 'read',
  kind: 'local',
  input: z.object({
    workflows: z
      .array(z.object({ file: z.string(), content: z.string().max(200_000) }))
      .default([]),
  }),
  output: z.object({
    findings: z.number(),
    added: z.number(),
    resolved: z.number(),
    rules: z.array(z.string()),
  }),
  timeoutMs: 60_000,
  allowedPaths: [],
  privilege: 'user',
  idempotencyKey: (_i, s) => `drift:${s?.id}`,
  execute: async (input, ctx) => {
    if (!ctx.server) throw new Error('SCAN_DRIFT needs a server');
    const d = await latestDiscovery(ctx.db, ctx.server.id);
    if (!d) throw new Error('Run discovery first: there is nothing to scan yet.');
    const res = await runDriftScan(ctx.db, {
      workspaceId: ctx.workspaceId,
      serverId: ctx.server.id,
      discoveryId: d.id,
      data: d.data as never,
      workflows: input.workflows,
    });
    for (const f of res.findings)
      ctx.log(`${f.severity.toUpperCase().padEnd(8)} ${f.title} (${f.evidence.length})`);
    return {
      output: {
        findings: res.findings.length,
        added: res.added,
        resolved: res.resolved,
        rules: res.findings.map((f) => f.rule),
      },
      changes: [],
    };
  },
});

export const discoveryOperations: AnyOperation[] = [
  DISCOVER_SERVER,
  DISCOVER_RUNTIME,
  DISCOVER_APP,
  DISCOVER_PIPELINE,
  SCAN_DRIFT,
];
