/**
 * COMPARE_SERVERS (issue 7): evidence, before go-live, that the new server serves the same app with
 * the same data as the old one. Read-only on both servers: GET requests to each server's own site
 * through --resolve (no cookies, no tokens, payment and messaging routes never requested), row counts
 * of every table, file counts and sizes of uploads and storage/app, and the names of the .env keys
 * (never their values). The report is stored on the migration; differences above the thresholds
 * block go-live until an approver accepts them.
 */
import { migrations } from '@tulia/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { envFileFor } from './backup';
import { runScript } from './remote';
import { type AnyOperation, defineOperation, type OpContext, type ServerRow } from './types';

const absPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]*$/)
  .refine((p) => !p.includes('..'));
const urlPath = z.string().regex(/^\/[A-Za-z0-9._~/-]{0,200}$/);

/**
 * Paths never requested, even with GET: payments, callbacks, messaging and anything that signs a user
 * in or out. Matched case-insensitively anywhere in the path.
 */
export const COMPARE_DENYLIST =
  /(pay|chapa|verify|callback|webhook|hook|sms|otp|mail|notif|remind|login|logout|register|password|reset|token|oauth|auth|cron|queue|job|delete|remove|destroy|send|import|export|generate|approve|publish|trigger|process|sync)/i;

/** Requested on both servers in addition to a sample of the old server's access log. */
export const DEFAULT_COMPARE_PATHS = ['/', '/robots.txt', '/favicon.ico', '/api', '/up'];

const MAX_PATHS = 60;

export interface HttpResponse {
  status: number;
  size: number;
  contentType: string;
  location: string;
}

export interface FileStats {
  files: number;
  bytes: number;
}

export interface ServerFacts {
  http: Record<string, HttpResponse>;
  rows: Record<string, number> | null;
  files: { uploads: FileStats; storageApp: FileStats };
  env: { keys: string[]; empty: string[] };
}

export interface Difference {
  kind: 'http' | 'database' | 'files' | 'env';
  item: string;
  source: string;
  target: string;
  /** Blocking differences stop go-live until an approver accepts them. */
  blocking: boolean;
  note: string;
}

export interface CompareThresholds {
  /** Response sizes further apart than this (percent) are reported, never blocking. */
  sizeTolerancePct: number;
  /** Row counts further apart than this (percent of the old server's count) block go-live. */
  rowTolerancePct: number;
  /** Row counts closer than this (rows) never block, whatever the percentage. */
  rowToleranceMin: number;
  /** File counts or bytes lower on the new server by more than this (percent) block go-live. */
  fileTolerancePct: number;
}

export interface ComparisonReport {
  at: string;
  runId: string | null;
  sourceName: string;
  targetName: string;
  thresholds: CompareThresholds;
  checked: { paths: number; tables: number; envKeys: number };
  files: { source: ServerFacts['files']; target: ServerFacts['files'] };
  differences: Difference[];
  blocking: number;
  /** Set when an approver accepts the blocking differences of this report. */
  accepted: { by: string | null; name: string; at: string; note: string | null } | null;
}

/**
 * The paths to request: the configured ones, then the access-log sample. Paths matching the built-in
 * denylist, or containing any of `skip` (the plan's own list of routes with side effects, matched
 * case-insensitively), are never requested.
 */
export function selectPaths(
  configured: string[],
  sampled: string[],
  max = MAX_PATHS,
  skip: string[] = [],
): string[] {
  const out: string[] = [];
  const skipped = (p: string) =>
    COMPARE_DENYLIST.test(p) || skip.some((x) => p.toLowerCase().includes(x.toLowerCase()));
  for (const p of [...configured, ...sampled]) {
    if (out.length >= max) break;
    if (!urlPath.safeParse(p).success || skipped(p) || out.includes(p)) continue;
    out.push(p);
  }
  return out;
}

/** Location without scheme and host, so http/https or the IP used does not count as a difference. */
function normalizeLocation(loc: string, domain: string): string {
  if (!loc) return '';
  try {
    const u = new URL(loc, `https://${domain}`);
    return u.host === domain ? `${u.pathname}${u.search}` : `${u.host}${u.pathname}${u.search}`;
  } catch {
    return loc;
  }
}

const mainType = (ct: string) => ct.split(';')[0]!.trim().toLowerCase();
const pctApart = (a: number, b: number) =>
  a === b ? 0 : (Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1)) * 100;

export function compareFacts(
  source: ServerFacts,
  target: ServerFacts,
  t: CompareThresholds,
  domain: string,
): Difference[] {
  const out: Difference[] = [];

  // HTTP: status, redirect target and content type must match; size is reported only.
  for (const [path, s] of Object.entries(source.http)) {
    const n = target.http[path];
    if (!n) continue;
    // No answer (000) or a server error on either side is never a match, even when both agree:
    // the comparison would otherwise pass without any real evidence.
    if (s.status === 0 || n.status === 0 || n.status >= 500) {
      out.push({
        kind: 'http',
        item: path,
        source: String(s.status).padStart(3, '0'),
        target: String(n.status).padStart(3, '0'),
        blocking: true,
        note:
          s.status === 0 || n.status === 0
            ? 'No answer; the page could not be compared.'
            : 'Server error on the new server.',
      });
      continue;
    }
    if (s.status !== n.status) {
      out.push({
        kind: 'http',
        item: path,
        source: String(s.status),
        target: String(n.status),
        blocking: true,
        note: 'Different status code.',
      });
      continue;
    }
    const sl = normalizeLocation(s.location, domain);
    const nl = normalizeLocation(n.location, domain);
    if (sl !== nl)
      out.push({
        kind: 'http',
        item: path,
        source: sl || '(none)',
        target: nl || '(none)',
        blocking: true,
        note: 'Redirects somewhere else.',
      });
    if (mainType(s.contentType) !== mainType(n.contentType))
      out.push({
        kind: 'http',
        item: path,
        source: mainType(s.contentType) || '(none)',
        target: mainType(n.contentType) || '(none)',
        blocking: true,
        note: 'Different content type.',
      });
    else if (Math.max(s.size, n.size) >= 512 && pctApart(s.size, n.size) > t.sizeTolerancePct)
      out.push({
        kind: 'http',
        item: path,
        source: `${s.size} bytes`,
        target: `${n.size} bytes`,
        blocking: false,
        note: `Sizes differ by more than ${t.sizeTolerancePct}%. Expected for pages that list live data.`,
      });
  }

  // Database: every table on both sides; row counts close enough. The old server keeps taking
  // writes after the restore, so small differences are expected and reported only.
  if (source.rows && target.rows) {
    for (const table of Object.keys(source.rows).sort()) {
      const s = source.rows[table]!;
      const n = target.rows[table];
      if (n === undefined) {
        out.push({
          kind: 'database',
          item: table,
          source: `${s} rows`,
          target: 'missing',
          blocking: true,
          note: 'The table does not exist on the new server.',
        });
        continue;
      }
      if (s === n) continue;
      const diff = Math.abs(s - n);
      const blocking =
        diff > t.rowToleranceMin && (diff / Math.max(s, 1)) * 100 > t.rowTolerancePct;
      out.push({
        kind: 'database',
        item: table,
        source: `${s} rows`,
        target: `${n} rows`,
        blocking,
        note: blocking
          ? `More than ${t.rowTolerancePct}% and ${t.rowToleranceMin} rows apart.`
          : 'Within the tolerance; the old server keeps taking writes until go-live.',
      });
    }
    for (const table of Object.keys(target.rows).sort())
      if (!(table in source.rows))
        out.push({
          kind: 'database',
          item: table,
          source: 'missing',
          target: `${target.rows[table]} rows`,
          blocking: true,
          note: 'The table exists only on the new server.',
        });
  }

  // Files: the new server may have fewer files only within the tolerance (the final sync copies
  // what changed since); more is reported only.
  for (const [key, label] of [
    ['uploads', 'public/uploads'],
    ['storageApp', 'storage/app'],
  ] as const) {
    const s = source.files[key];
    const n = target.files[key];
    for (const [unit, a, b] of [
      ['files', s.files, n.files],
      ['bytes', s.bytes, n.bytes],
    ] as const) {
      if (a === b) continue;
      const blocking = b < a && ((a - b) / Math.max(a, 1)) * 100 > t.fileTolerancePct;
      out.push({
        kind: 'files',
        item: `${label} (${unit})`,
        source: String(a),
        target: String(b),
        blocking,
        note: blocking
          ? `The new server has more than ${t.fileTolerancePct}% fewer ${unit}.`
          : 'Within the tolerance; the final sync copies what changed.',
      });
    }
  }

  // .env: key names only. A key set on the old server must be set on the new one.
  const sKeys = new Set(source.env.keys);
  const nKeys = new Set(target.env.keys);
  const sEmpty = new Set(source.env.empty);
  const nEmpty = new Set(target.env.empty);
  for (const k of [...sKeys].sort()) {
    if (!nKeys.has(k))
      out.push({
        kind: 'env',
        item: k,
        source: sEmpty.has(k) ? 'empty' : 'set',
        target: 'missing',
        blocking: !sEmpty.has(k),
        note: 'The key is not in the new .env.',
      });
    else if (nEmpty.has(k) && !sEmpty.has(k))
      out.push({
        kind: 'env',
        item: k,
        source: 'set',
        target: 'empty',
        blocking: true,
        note: 'The key is empty in the new .env.',
      });
  }
  for (const k of [...nKeys].sort())
    if (!sKeys.has(k))
      out.push({
        kind: 'env',
        item: k,
        source: 'missing',
        target: nEmpty.has(k) ? 'empty' : 'set',
        blocking: false,
        note: 'The key is only in the new .env.',
      });
  return out;
}

// ------------------------------------------------------------------ parsing script output

const decode = (b64: string | undefined) =>
  b64 ? Buffer.from(b64, 'base64').toString('utf8') : '';
const lines = (s: string) => s.split('\n').filter((l) => l.trim() !== '');

export function parseResponses(b64: string | undefined): Record<string, HttpResponse> {
  const out: Record<string, HttpResponse> = {};
  for (const l of lines(decode(b64))) {
    const [path, status, size, contentType, location] = l.split('\t');
    if (!path) continue;
    out[path] = {
      status: Number(status ?? 0),
      size: Math.round(Number(size ?? 0)),
      contentType: contentType ?? '',
      location: location ?? '',
    };
  }
  return out;
}

export function parseCounts(b64: string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines(decode(b64))) {
    const [table, n] = l.split('\t');
    if (table) out[table] = Number(n ?? 0);
  }
  return out;
}

function parseStats(v: string | undefined): FileStats {
  const [files, bytes] = (v ?? '0\t0').split('\t');
  return { files: Number(files ?? 0), bytes: Number(bytes ?? 0) };
}

// ------------------------------------------------------------------ the operation

async function factsOf(
  ctx: OpContext,
  server: ServerRow,
  o: { base: string; database: string; envFile: string; domain: string; delay: number },
  paths: string[],
): Promise<ServerFacts> {
  ctx.log(`\nReading ${server.name}…`);
  const http = paths.length
    ? (
        await runScript(
          ctx,
          server,
          'compare-servers.sh',
          ['http', o.domain, o.delay.toFixed(2), ...paths],
          { timeoutMs: 30_000 * paths.length + 60_000 },
        )
      ).results
    : {};
  let rows: Record<string, number> | null = null;
  try {
    rows = parseCounts(
      (
        await runScript(ctx, server, 'db-row-counts.sh', [o.database, o.envFile], {
          timeoutMs: 1_800_000,
        })
      ).results.counts,
    );
  } catch (err) {
    ctx.log(`Could not count the rows on ${server.name}: ${(err as Error).message}`);
  }
  const files = (await runScript(ctx, server, 'compare-servers.sh', ['files', o.base])).results;
  const env = (await runScript(ctx, server, 'compare-servers.sh', ['envkeys', o.envFile])).results;
  return {
    http: parseResponses(http.responses),
    rows,
    files: { uploads: parseStats(files.uploads), storageApp: parseStats(files.storage_app) },
    env: { keys: lines(decode(env.keys)), empty: lines(decode(env.empty)) },
  };
}

export const COMPARE_SERVERS = defineOperation({
  id: 'COMPARE_SERVERS',
  title: 'Compare the old and new servers',
  description:
    'Requests the same pages on both servers (GET only, no cookies or tokens; payment, callback and messaging routes are never requested), compares status codes, redirects, content types and sizes, the row count of every table, the files in uploads and storage/app, and the names of the .env keys. Values are never read. Differences above the thresholds block go-live until an approver accepts them. Reads only.',
  tier: 'read',
  kind: 'local',
  input: z.object({
    domain: z.string().regex(/^[a-z0-9.-]+$/),
    baseDirectory: absPath,
    sourceBaseDirectory: absPath,
    database: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    sourceDatabase: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    paths: z.array(urlPath).max(MAX_PATHS).default(DEFAULT_COMPARE_PATHS),
    sampleSize: z.number().int().min(0).max(MAX_PATHS).default(40),
    /** Extra path fragments never requested: the app's GET routes that send, charge or change things. */
    skipPaths: z.array(z.string().min(2).max(100)).max(100).default([]),
    delaySeconds: z.number().min(0).max(5).default(0.25),
    sizeTolerancePct: z.number().min(0).max(100).default(20),
    rowTolerancePct: z.number().min(0).max(100).default(5),
    rowToleranceMin: z.number().int().min(0).default(100),
    fileTolerancePct: z.number().min(0).max(100).default(5),
  }),
  output: z.object({
    paths: z.number(),
    tables: z.number(),
    differences: z.number(),
    blocking: z.number(),
  }),
  // Two row counts (up to 30 min each), two rounds of page requests and the file walks.
  timeoutMs: 3 * 3_600_000,
  allowedPaths: [],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `compare-servers:${s?.id}:${i.baseDirectory}`,
  execute: async (input, ctx) => {
    const source = ctx.roles.source;
    const target = ctx.roles.target ?? ctx.server;
    if (!source || !target)
      throw new Error('COMPARE_SERVERS runs inside a migration that has an old and a new server.');

    const sample = (
      await runScript(ctx, source, 'compare-servers.sh', ['sample', String(input.sampleSize)])
    ).results;
    const paths = selectPaths(input.paths, lines(decode(sample.paths)), MAX_PATHS, input.skipPaths);
    ctx.log(
      `Requesting ${paths.length} paths on both servers (GET, ${input.delaySeconds} s apart).`,
    );

    const common = { domain: input.domain, delay: input.delaySeconds };
    const src = await factsOf(
      ctx,
      source,
      {
        ...common,
        base: input.sourceBaseDirectory,
        database: input.sourceDatabase,
        envFile: await envFileFor(ctx.db, source, input.sourceBaseDirectory),
      },
      paths,
    );
    const tgt = await factsOf(
      ctx,
      target,
      {
        ...common,
        base: input.baseDirectory,
        database: input.database,
        envFile: `${input.baseDirectory}/.env`,
      },
      paths,
    );

    const thresholds: CompareThresholds = {
      sizeTolerancePct: input.sizeTolerancePct,
      rowTolerancePct: input.rowTolerancePct,
      rowToleranceMin: input.rowToleranceMin,
      fileTolerancePct: input.fileTolerancePct,
    };
    const differences = compareFacts(src, tgt, thresholds, input.domain);
    if (!src.rows || !tgt.rows)
      differences.push({
        kind: 'database',
        item: 'row counts',
        source: src.rows ? 'counted' : 'not counted',
        target: tgt.rows ? 'counted' : 'not counted',
        blocking: true,
        note: 'The databases could not be compared; see the step log.',
      });
    const blocking = differences.filter((d) => d.blocking).length;
    const report: ComparisonReport = {
      at: new Date().toISOString(),
      runId: ctx.runId,
      sourceName: source.name,
      targetName: target.name,
      thresholds,
      checked: {
        paths: paths.length,
        tables: Object.keys(src.rows ?? {}).length,
        envKeys: src.env.keys.length,
      },
      files: { source: src.files, target: tgt.files },
      differences,
      blocking,
      accepted: null,
    };
    ctx.runState.serverComparison = report;

    ctx.log('');
    for (const d of differences)
      ctx.log(
        `${d.blocking ? '✗' : '•'} ${d.kind} ${d.item}: old ${d.source}, new ${d.target}. ${d.note}`,
      );
    ctx.log(
      differences.length === 0
        ? 'No differences.'
        : `${differences.length} differences, ${blocking} blocking go-live.`,
    );
    return {
      output: {
        paths: paths.length,
        tables: report.checked.tables,
        differences: differences.length,
        blocking,
      },
      changes: [],
    };
  },
  persist: async (_out, _input, ctx) => {
    const report = ctx.runState.serverComparison as ComparisonReport | undefined;
    delete ctx.runState.serverComparison;
    if (!report || !ctx.roles.migrationId) return;
    const [m] = await ctx.db
      .select()
      .from(migrations)
      .where(eq(migrations.id, ctx.roles.migrationId));
    if (!m) return;
    // A new report replaces the previous one and its acceptance.
    await ctx.db
      .update(migrations)
      .set({ draft: { ...m.draft, serverComparison: report } })
      .where(eq(migrations.id, m.id));
  },
});

export const compareOperations: AnyOperation[] = [COMPARE_SERVERS];
