import { Transform } from 'node:stream';
import { backups, type Db } from '@tulia/db';
import type { DiscoveryData } from '@tulia/shared';
import { z } from 'zod';
import { latestDiscovery } from '../discovery';
import { loadScript } from '../scripts';
import type { RemoteExecutor, Target } from '../ssh/executor';
import { need, results } from './results';
import { type AnyOperation, defineOperation, type OpContext, type ServerRow } from './types';

export interface BackupArtifact {
  backupId: string;
  kind: 'database' | 'files' | 'release';
  serverId: string;
  path: string;
  sha256: string;
  bytes: number;
  tables?: number;
  files?: number;
  database?: string;
}

const dbName = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const absPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]*$/)
  .refine((p) => !p.includes('..'));

export function backupDir(ctx: OpContext): string {
  return `/var/backups/tulia/${(ctx.runId ?? 'adhoc').slice(0, 8)}`;
}

export async function envFileFor(
  db: Db,
  server: ServerRow,
  fallbackBase?: string,
): Promise<string> {
  const d = await latestDiscovery(db, server.id);
  const data = d?.data as unknown as DiscoveryData | undefined;
  return data?.app.envFile ?? `${data?.app.baseDirectory ?? fallbackBase ?? '/var/www/app'}/.env`;
}

function backupsState(ctx: OpContext): Record<string, BackupArtifact> {
  ctx.runState.backups ??= {};
  return ctx.runState.backups as Record<string, BackupArtifact>;
}

async function recordBackup(
  ctx: OpContext,
  a: Omit<BackupArtifact, 'backupId'>,
  manifest: Record<string, unknown>,
) {
  const [row] = await ctx.db
    .insert(backups)
    .values({
      workspaceId: ctx.workspaceId,
      migrationId: ctx.roles.migrationId,
      serverId: a.serverId,
      runId: ctx.runId,
      kind: a.kind,
      manifest: { ...manifest, createdAt: new Date().toISOString() },
      checksums: { [a.path]: a.sha256 },
      location: `server:${a.serverId}:${a.path}`,
      sizeBytes: a.bytes,
    })
    .returning();
  backupsState(ctx)[a.kind] = { ...a, backupId: row!.id };
}

export const BACKUP_DATABASE = defineOperation({
  id: 'BACKUP_DATABASE',
  title: 'Back up the database',
  description:
    'Dumps one database with mariadb-dump --single-transaction --routines --triggers --events and records its SHA-256. Credentials are read from the app .env on the server and never leave it. The database is only read.',
  tier: 'additive',
  kind: 'ssh',
  script: 'backup-database.sh',
  input: z.object({
    database: dbName,
    envFile: absPath.optional(),
    /** Refuse unless the disk can hold the dump and the scratch restore that verifies it. */
    checkSpace: z.boolean().optional(),
  }),
  output: z.object({ path: z.string(), sha256: z.string(), bytes: z.number(), tables: z.number() }),
  timeoutMs: 3_600_000,
  allowedPaths: ['/var/backups/tulia'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `backup-db:${s?.id}:${i.database}`,
  args: async (i, ctx) => [
    i.database,
    i.envFile ?? (await envFileFor(ctx.db, ctx.server!)),
    `${backupDir(ctx)}/${ctx.server!.id.slice(0, 8)}`,
    i.checkSpace ? 'check-space' : '',
  ],
  parse: (stdout) => {
    const r = results(stdout);
    return {
      path: need(r, 'path'),
      sha256: need(r, 'sha256'),
      bytes: Number(need(r, 'bytes')),
      tables: Number(need(r, 'tables')),
    };
  },
  persist: async (out, input, ctx) => {
    await recordBackup(
      ctx,
      {
        kind: 'database',
        serverId: ctx.server!.id,
        path: out.path,
        sha256: out.sha256,
        bytes: out.bytes,
        tables: out.tables,
        database: input.database,
      },
      {
        database: input.database,
        tables: out.tables,
        files: [{ name: 'database.sql.gz', path: out.path, sha256: out.sha256, bytes: out.bytes }],
      },
    );
  },
});

export const BACKUP_FILES = defineOperation({
  id: 'BACKUP_FILES',
  title: 'Back up uploads and storage',
  description:
    'Archives public/uploads and storage/app (without storage/app/backups) into one tar.gz and records its SHA-256 and file count. The files are only read.',
  tier: 'additive',
  kind: 'ssh',
  script: 'backup-files.sh',
  input: z.object({
    baseDirectory: absPath,
    exclude: z.array(z.string()).default(['storage/app/backups']),
  }),
  output: z.object({
    path: z.string(),
    sha256: z.string(),
    bytes: z.number(),
    files: z.number(),
    release: z
      .object({ path: z.string(), sha256: z.string(), bytes: z.number(), name: z.string() })
      .nullable(),
  }),
  timeoutMs: 3_600_000,
  allowedPaths: ['/var/backups/tulia'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `backup-files:${s?.id}:${i.baseDirectory}`,
  args: (i, ctx) => [i.baseDirectory, `${backupDir(ctx)}/${ctx.server!.id.slice(0, 8)}`],
  parse: (stdout) => {
    const r = results(stdout);
    return {
      path: need(r, 'path'),
      sha256: need(r, 'sha256'),
      bytes: Number(need(r, 'bytes')),
      files: Number(need(r, 'files')),
      release: r.release_path
        ? {
            path: r.release_path,
            sha256: need(r, 'release_sha256'),
            bytes: Number(need(r, 'release_bytes')),
            name: r.release_name ?? '',
          }
        : null,
    };
  },
  persist: async (out, _i, ctx) => {
    await recordBackup(
      ctx,
      {
        kind: 'files',
        serverId: ctx.server!.id,
        path: out.path,
        sha256: out.sha256,
        bytes: out.bytes,
        files: out.files,
      },
      {
        excludes: ['storage/app/backups'],
        files: [
          {
            name: 'files.tar.gz',
            path: out.path,
            sha256: out.sha256,
            bytes: out.bytes,
            count: out.files,
          },
        ],
      },
    );
    if (out.release) {
      await recordBackup(
        ctx,
        {
          kind: 'release',
          serverId: ctx.server!.id,
          path: out.release.path,
          sha256: out.release.sha256,
          bytes: out.release.bytes,
        },
        {
          release: out.release.name,
          files: [{ ...out.release, name: 'release.tar.gz', release: out.release.name }],
        },
      );
    }
  },
});

export const VERIFY_BACKUP = defineOperation({
  id: 'VERIFY_BACKUP',
  title: 'Verify the backup',
  description:
    'Checks the SHA-256 of each backup file, lists the archive, counts files and restores the dump into a scratch database that is dropped afterwards. Fails if anything does not match.',
  tier: 'read',
  kind: 'ssh',
  script: 'verify-backup.sh',
  input: z.object({ envFile: absPath.optional() }),
  output: z.object({
    verified: z.boolean(),
    restoredTables: z.number().nullable(),
    files: z.number().nullable(),
  }),
  timeoutMs: 3_600_000,
  allowedPaths: [],
  privilege: 'root',
  idempotencyKey: (_i, s) => `verify:${s?.id}`,
  args: async (i, ctx) => {
    const b = backupsState(ctx);
    if (!b.database && !b.files)
      throw new Error(
        'There is no backup in this run to verify. Run BACKUP_DATABASE or BACKUP_FILES first.',
      );
    return [
      b.database?.path ?? '',
      b.database?.sha256 ?? '',
      b.files?.path ?? '',
      b.files?.sha256 ?? '',
      String(b.database?.tables ?? 0),
      i.envFile ?? (await envFileFor(ctx.db, ctx.server!)),
    ];
  },
  parse: (stdout) => {
    const r = results(stdout);
    return {
      verified: r.verified === '1',
      restoredTables: r.restoredTables ? Number(r.restoredTables) : null,
      files: r.files ? Number(r.files) : null,
    };
  },
  persist: async (out, _i, ctx) => {
    const { eq } = await import('drizzle-orm');
    for (const a of Object.values(backupsState(ctx))) {
      await ctx.db
        .update(backups)
        .set({ verifiedAt: new Date(), verifyResult: out })
        .where(eq(backups.id, a.backupId));
    }
  },
});

// ------------------------------------------------------------------ transfers

export async function remoteFileInfo(
  executor: RemoteExecutor,
  target: Target,
  path: string,
  sha = false,
  signal?: AbortSignal,
) {
  const res = await executor.exec(target, {
    script: loadScript('file-info.sh').content,
    args: [path, sha ? 'sha' : ''],
    timeoutMs: 600_000,
    sudo: true,
    ...(signal ? { signal } : {}),
  });
  if (res.code !== 0) throw new Error(res.stderr.trim() || 'Could not read file information.');
  const r = results(res.stdout);
  return { exists: r.exists === '1', bytes: Number(r.bytes ?? 0), sha256: r.sha256 ?? null };
}

/** Streams a file from one server to another through the worker's memory only, resuming partial copies. */
export async function streamFile(
  ctx: OpContext,
  from: { executor: RemoteExecutor; target: Target; path: string; bytes: number; sha256: string },
  to: { executor: RemoteExecutor; target: Target; path: string },
): Promise<{ resumedFrom: number; sent: number }> {
  const dir = to.path.replace(/\/[^/]+$/, '');
  const prep = await to.executor.exec(to.target, {
    script: loadScript('prepare-dir.sh').content,
    args: [dir],
    timeoutMs: 60_000,
    sudo: true,
    signal: ctx.signal,
  });
  if (prep.code !== 0) throw new Error(prep.stderr.trim() || `Cannot create ${dir}.`);
  let existing = await remoteFileInfo(to.executor, to.target, to.path, false, ctx.signal);
  if (existing.bytes > from.bytes) existing = { exists: false, bytes: 0, sha256: null };
  if (existing.bytes === from.bytes) {
    const full = await remoteFileInfo(to.executor, to.target, to.path, true, ctx.signal);
    if (full.sha256 === from.sha256) {
      ctx.log(`${to.path} is already complete on the new server; nothing to send.`);
      return { resumedFrom: from.bytes, sent: 0 };
    }
    existing = { exists: false, bytes: 0, sha256: null };
  }
  const offset = existing.bytes;
  if (offset > 0) ctx.log(`Resuming ${to.path} from ${offset} of ${from.bytes} bytes.`);
  let sent = 0;
  let nextReport = from.bytes / 4;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (ctx.signal.aborted) {
        cb(new Error('Cancelled'));
        return;
      }
      sent += chunk.length;
      if (offset + sent >= nextReport) {
        ctx.log(
          `${Math.round(((offset + sent) / from.bytes) * 100)}% of ${to.path.split('/').pop()}`,
        );
        nextReport += from.bytes / 4;
      }
      cb(null, chunk);
    },
  });
  const source = await from.executor.readFile(from.target, from.path, { sudo: true, offset });
  ctx.signal.addEventListener('abort', () => source.destroy(new Error('Cancelled')), {
    once: true,
  });
  await to.executor.writeFile(to.target, to.path, source.pipe(meter), {
    sudo: true,
    append: offset > 0,
    ...(offset === 0 ? { mode: '600' } : {}),
  });
  const done = await remoteFileInfo(to.executor, to.target, to.path, true, ctx.signal);
  if (done.sha256 !== from.sha256) {
    throw new Error(
      `Checksum mismatch for ${to.path} after transfer (expected ${from.sha256.slice(0, 12)}…, got ${(done.sha256 ?? 'none').slice(0, 12)}…). Run the step again to resend.`,
    );
  }
  ctx.log(`✓ ${to.path} verified (${from.bytes} bytes, sha256 ${from.sha256.slice(0, 12)}…).`);
  return { resumedFrom: offset, sent };
}

export const TRANSFER_ARTIFACT = defineOperation({
  id: 'TRANSFER_ARTIFACT',
  title: 'Transfer the backup',
  description:
    'Streams the verified backups from the old server to the new server through Tulia, checks SHA-256 on arrival and resumes a partial copy. No copy is written to the Tulia worker.',
  tier: 'additive',
  kind: 'local',
  input: z.object({
    kinds: z
      .array(z.enum(['database', 'files', 'release']))
      .default(['database', 'files', 'release']),
  }),
  output: z.object({
    files: z.array(
      z.object({ kind: z.string(), path: z.string(), bytes: z.number(), resumedFrom: z.number() }),
    ),
  }),
  timeoutMs: 6 * 3_600_000,
  allowedPaths: ['/var/backups/tulia'],
  privilege: 'root',
  retries: 2,
  idempotencyKey: (_i, s) => `transfer:${s?.id}`,
  execute: async (input, ctx) => {
    if (!ctx.server) throw new Error('TRANSFER_ARTIFACT needs the new server');
    const b = backupsState(ctx);
    const files: { kind: string; path: string; bytes: number; resumedFrom: number }[] = [];
    const to = await ctx.connect(ctx.server);
    for (const kind of input.kinds) {
      const a = b[kind];
      if (!a) continue;
      const fromServer =
        a.serverId === ctx.roles.source?.id ? ctx.roles.source : await loadServer(ctx, a.serverId);
      if (!fromServer) throw new Error('The server that holds the backup is no longer registered.');
      const from = await ctx.connect(fromServer);
      // Stable per artifact (not per run), so a later run resumes a partial copy.
      const dest = `/var/backups/tulia/incoming/${a.sha256.slice(0, 16)}-${a.path.split('/').pop()}`;
      const r = await streamFile(
        ctx,
        { ...from, path: a.path, bytes: a.bytes, sha256: a.sha256 },
        { ...to, path: dest },
      );
      files.push({ kind, path: dest, bytes: a.bytes, resumedFrom: r.resumedFrom });
      ctx.runState.transferred = {
        ...((ctx.runState.transferred as object) ?? {}),
        [kind]: { path: dest, sha256: a.sha256, bytes: a.bytes, tables: a.tables },
      };
    }
    if (files.length === 0) throw new Error('There is no backup in this run to transfer.');
    return {
      output: { files },
      changes: files.map((f) => `Copied ${f.path.split('/').pop()} to the new server`),
    };
  },
});

async function loadServer(ctx: OpContext, id: string): Promise<ServerRow | null> {
  const { servers } = await import('@tulia/db');
  const { eq } = await import('drizzle-orm');
  const [s] = await ctx.db.select().from(servers).where(eq(servers.id, id));
  return s ?? null;
}

/** Reads a small file from a server into memory (never to disk). */
export async function readSmallFile(
  executor: RemoteExecutor,
  target: Target,
  path: string,
  limit = 1_048_576,
): Promise<Buffer> {
  const stream = await executor.readFile(target, path, { sudo: true });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of stream) {
    size += (c as Buffer).length;
    if (size > limit)
      throw new Error(`${path} is larger than ${limit} bytes; refusing to hold it in memory.`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Registered by Phase 6: rewrites a source .env for the new server (G.7). */
export type EnvTransform = (
  env: string,
  ctx: OpContext,
) => Promise<{ content: string; changes: string[] }>;
export const envTransforms: Record<string, EnvTransform> = {};

export const TRANSFER_SECRET = defineOperation({
  id: 'TRANSFER_SECRET',
  title: 'Transfer a secret',
  description:
    'Moves a secret file (.env, TLS key, PSK) from the old server to the new server in memory and installs it with the given mode and owner. The value is never logged, stored or written to the Tulia worker.',
  tier: 'additive',
  kind: 'local',
  input: z.object({
    kind: z.enum(['env', 'tls-cert', 'tls-key', 'file']),
    sourcePath: absPath.optional(),
    path: absPath,
    mode: z.string().regex(/^[0-7]{3,4}$/),
    owner: z.string().regex(/^[a-z_][a-z0-9_-]*:[a-z_][a-z0-9_-]*$/),
    transform: z.string().optional(),
    /** Options for the transform (non-secret): target database, app user, directories. */
    transformOptions: z.record(z.string(), z.string()).optional(),
  }),
  output: z.object({ path: z.string(), bytes: z.number(), changedKeys: z.array(z.string()) }),
  timeoutMs: 120_000,
  allowedPaths: ['/var/www', '/etc/ssl', '/etc/nginx/ssl', '/etc/ipsec.secrets'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `secret:${s?.id}:${i.path}`,
  execute: async (input, ctx) => {
    if (!ctx.server) throw new Error('TRANSFER_SECRET needs the new server');
    const source = ctx.roles.source;
    if (!source)
      throw new Error('TRANSFER_SECRET runs inside a migration (it needs the old server).');
    const sourcePath =
      input.sourcePath ?? (input.kind === 'env' ? await envFileFor(ctx.db, source) : undefined);
    if (!sourcePath) throw new Error('Say which file to read on the old server (sourcePath).');
    const from = await ctx.connect(source);
    let content = (await readSmallFile(from.executor, from.target, sourcePath)).toString('utf8');
    // Every value in the file is a potential secret: make sure none can reach logs or output.
    for (const line of content.split('\n')) {
      const v = line.includes('=')
        ? line
            .slice(line.indexOf('=') + 1)
            .trim()
            .replace(/^["']|["']$/g, '')
        : line.trim();
      ctx.redactor.addSecret(v);
    }
    let changes: string[] = [];
    if (input.transform) {
      ctx.runState.envOptions = input.transformOptions ?? {};
      const t = envTransforms[input.transform];
      if (!t) throw new Error(`Unknown transform ${input.transform}`);
      const r = await t(content, ctx);
      content = r.content;
      changes = r.changes;
      for (const c of changes) ctx.log(c);
    }
    const to = await ctx.connect(ctx.server);
    const res = await to.executor.exec(to.target, {
      script: loadScript('write-secret.sh').content,
      args: [input.path, input.mode, input.owner],
      stdin: content,
      timeoutMs: 60_000,
      sudo: true,
      signal: ctx.signal,
    });
    if (res.code !== 0)
      throw new Error(ctx.redactor.redact(res.stderr.trim()) || 'Writing the secret failed.');
    ctx.log(
      `Installed ${input.path} (${input.mode} ${input.owner}) on ${ctx.server.name}. Contents not shown.`,
    );
    const bytes = Buffer.byteLength(content);
    content = '';
    return {
      output: { path: input.path, bytes, changedKeys: changes.map((c) => c.split(' ')[0] ?? c) },
      changes: [`Installed ${input.path} on ${ctx.server.name}`],
    };
  },
});

export const backupOperations: AnyOperation[] = [
  BACKUP_DATABASE,
  BACKUP_FILES,
  VERIFY_BACKUP,
  TRANSFER_ARTIFACT,
  TRANSFER_SECRET,
];
