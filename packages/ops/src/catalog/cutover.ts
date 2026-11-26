/**
 * Go-live and rollback operations (Part G.9): maintenance mode, the final file sync, TLS, the static
 * IP move and the new-writes check. Secret material (the TLS key) is moved in memory only.
 */
import { migrations, servers } from '@tulia/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { backupDir, envFileFor, readSmallFile, streamFile } from './backup';
import { runScript } from './remote';
import { results } from './results';
import { type AnyOperation, defineOperation, type OpContext, type ServerRow } from './types';

const absPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]*$/)
  .refine((p) => !p.includes('..') && !p.endsWith('/'));
const unixName = z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/);
const phpBinary = z.string().regex(/^(php[0-9.]*|\/[A-Za-z0-9._/-]+\/php[0-9.]*)$/);
const domain = z.string().regex(/^[a-z0-9.-]+$/);

// ------------------------------------------------------------------ maintenance mode

function maintenance(id: 'MAINTENANCE_ON' | 'MAINTENANCE_OFF', on: boolean) {
  return defineOperation({
    id,
    title: on ? 'Maintenance mode on' : 'Maintenance mode off',
    description: on
      ? "Runs artisan down (retry after 60 s) as the owner of the app code and checks Laravel's maintenance marker."
      : 'Runs artisan up as the owner of the app code and checks the maintenance marker is gone.',
    tier: 'cutover',
    kind: 'ssh',
    script: 'maintenance.sh',
    input: z.object({ baseDirectory: absPath, phpExecutable: phpBinary.optional() }),
    output: z.object({ down: z.boolean() }),
    timeoutMs: 120_000,
    allowedPaths: ['storage/framework/down'],
    privilege: 'root',
    rollback: on ? 'MAINTENANCE_OFF' : 'MAINTENANCE_ON',
    idempotencyKey: (i, s) => `${id}:${s?.id}:${i.baseDirectory}`,
    args: (i) => [i.baseDirectory, on ? 'on' : 'off', i.phpExecutable ?? ''],
    parse: (stdout) => ({ down: results(stdout).down === '1' }),
  });
}

export const MAINTENANCE_ON = maintenance('MAINTENANCE_ON', true);
export const MAINTENANCE_OFF = maintenance('MAINTENANCE_OFF', false);

// ------------------------------------------------------------------ final sync

export const FINAL_SYNC = defineOperation({
  id: 'FINAL_SYNC',
  title: 'Final sync of uploads and storage',
  description:
    'Compares public/uploads and storage/app (without storage/app/backups) on both servers and copies only new or changed files from the old server, through Tulia, with a checksum. Nothing is deleted on the new server.',
  tier: 'cutover',
  kind: 'local',
  input: z.object({
    baseDirectory: absPath,
    sourceBaseDirectory: absPath,
    owner: unixName.default('deploy'),
    group: unixName.default('www-data'),
  }),
  output: z.object({ files: z.number(), bytes: z.number() }),
  timeoutMs: 6 * 3_600_000,
  allowedPaths: ['public/uploads', 'storage/app', '/var/backups/tulia'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `final-sync:${s?.id}:${i.baseDirectory}`,
  execute: async (input, ctx) => {
    const target = ctx.server;
    const source = ctx.roles.source;
    if (!target || !source)
      throw new Error('FINAL_SYNC runs inside a migration on the new server.');
    const dir = `${backupDir(ctx)}/sync`;
    const m = await runScript(ctx, target, 'sync-files.sh', ['manifest', input.baseDirectory, dir]);
    const to = await ctx.connect(target);
    const manifest = await readSmallFile(
      to.executor,
      to.target,
      m.results.path ?? `${dir}/target-manifest.tsv`,
      64 * 1_048_576,
    );
    ctx.log(`The new server has ${m.results.files ?? '?'} files in uploads and storage/app.`);
    const pack = await runScript(
      ctx,
      source,
      'sync-files.sh',
      ['pack', input.sourceBaseDirectory, dir],
      { stdin: manifest, timeoutMs: 3_600_000 },
    );
    const changed = Number(pack.results.files ?? 0);
    if (changed === 0 || !pack.results.path || !pack.results.sha256) {
      return { output: { files: 0, bytes: 0 }, changes: [] };
    }
    const bytes = Number(pack.results.bytes ?? 0);
    const sha = pack.results.sha256;
    const from = await ctx.connect(source);
    const dest = `/var/backups/tulia/incoming/${sha.slice(0, 16)}-final-sync.tar.gz`;
    await streamFile(
      ctx,
      { ...from, path: pack.results.path, bytes, sha256: sha },
      { ...to, path: dest },
    );
    const applied = await runScript(ctx, target, 'sync-files.sh', [
      'apply',
      input.baseDirectory,
      dest,
      sha,
      input.owner,
      input.group,
    ]);
    return {
      output: { files: Number(applied.results.files ?? changed), bytes },
      changes: [...pack.changes, ...applied.changes],
    };
  },
});

// ------------------------------------------------------------------ TLS

export const INSTALL_TLS = defineOperation({
  id: 'INSTALL_TLS',
  title: 'Install the TLS certificate',
  description:
    "transfer: copies the old server's current certificate and key in memory to /etc/nginx/ssl/<domain> on the new server and points the site at them. certbot: issues a certificate with certbot --webroot, points the site at it, adds a reload hook and enables renewal. nginx -t runs first; the previous site is restored if it fails.",
  tier: 'additive',
  kind: 'local',
  input: z.object({
    domain,
    mode: z.enum(['transfer', 'certbot']),
    sourceCertPath: absPath.optional(),
    sourceKeyPath: absPath.optional(),
    webroot: absPath.default('/var/www/letsencrypt'),
  }),
  output: z.object({
    certPath: z.string(),
    notAfter: z.string().nullable(),
    issuer: z.string().nullable(),
  }),
  timeoutMs: 600_000,
  allowedPaths: [
    '/etc/nginx/ssl',
    '/etc/nginx/sites-available',
    '/etc/nginx/conf.d',
    '/etc/letsencrypt',
  ],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `tls:${s?.id}:${i.domain}:${i.mode}`,
  execute: async (input, ctx) => {
    const target = ctx.server;
    if (!target) throw new Error('INSTALL_TLS needs the new server.');
    const changes: string[] = [];
    let r: Awaited<ReturnType<typeof runScript>>;
    let certPath: string;
    if (input.mode === 'transfer') {
      const source = ctx.roles.source;
      if (!source) throw new Error('INSTALL_TLS transfer runs inside a migration.');
      const certSrc =
        input.sourceCertPath ?? `/opt/bitnami/letsencrypt/certificates/${input.domain}.crt`;
      const keySrc =
        input.sourceKeyPath ?? `/opt/bitnami/letsencrypt/certificates/${input.domain}.key`;
      const from = await ctx.connect(source);
      const cert = (await readSmallFile(from.executor, from.target, certSrc)).toString('utf8');
      const key = (await readSmallFile(from.executor, from.target, keySrc)).toString('utf8');
      ctx.redactor.addSecret(key.trim());
      if (from.executor.kind !== 'fake') {
        if (!cert.includes('BEGIN CERTIFICATE'))
          throw new Error(`${certSrc} on the old server is not a PEM certificate.`);
        if (!/BEGIN [A-Z ]*PRIVATE KEY/.test(key))
          throw new Error(`${keySrc} on the old server is not a PEM private key.`);
      }
      const dir = `/etc/nginx/ssl/${input.domain}`;
      certPath = `${dir}/fullchain.pem`;
      const keyPath = `${dir}/privkey.pem`;
      await runScript(ctx, target, 'write-secret.sh', [certPath, '644', 'root:root'], {
        stdin: cert,
      });
      await runScript(ctx, target, 'write-secret.sh', [keyPath, '600', 'root:root'], {
        stdin: key,
      });
      changes.push(`Copied the certificate and key for ${input.domain} from the old server`);
      r = await runScript(ctx, target, 'tls.sh', ['install', input.domain, certPath, keyPath]);
    } else {
      certPath = `/etc/letsencrypt/live/${input.domain}/fullchain.pem`;
      r = await runScript(ctx, target, 'tls.sh', ['certbot', input.domain, input.webroot], {
        timeoutMs: 600_000,
      });
    }
    return {
      output: {
        certPath,
        notAfter: r.results.not_after ?? null,
        issuer: r.results.issuer ?? null,
      },
      changes: [...changes, ...r.changes],
    };
  },
});

// ------------------------------------------------------------------ static IP

async function updateAddress(
  ctx: OpContext,
  server: ServerRow,
  publicIp: string | null,
  staticIpName: string | null,
) {
  // Servers addressed by their public IP follow it; others (a DNS name, a tunnel) keep their host.
  const followsIp = server.publicIp !== null && server.host === server.publicIp && publicIp;
  await ctx.db
    .update(servers)
    .set({
      publicIp,
      staticIpName,
      ...(followsIp ? { host: publicIp } : {}),
      updatedAt: new Date(),
    })
    .where(eq(servers.id, server.id));
  if (followsIp && server.host !== publicIp)
    ctx.log(`Tulia now reaches ${server.name} at ${publicIp} (its host key is unchanged).`);
}

export const MOVE_STATIC_IP = defineOperation({
  id: 'MOVE_STATIC_IP',
  title: 'Move the static IP',
  description:
    'Detaches the named Lightsail static IP from one instance of the migration and attaches it to the other, then waits until the instance reports it. DNS does not change. Refuses if the IP is attached to an instance outside the migration.',
  tier: 'cutover',
  kind: 'api',
  input: z.object({
    staticIpName: z.string().min(1).nullable().optional(),
    staticIp: z.string().nullable().optional(),
    to: z.enum(['target', 'source']).default('target'),
  }),
  output: z.object({
    staticIp: z.string(),
    from: z.string(),
    to: z.string(),
    moved: z.boolean(),
  }),
  timeoutMs: 600_000,
  allowedPaths: [],
  privilege: 'user',
  rollback: 'MOVE_STATIC_IP',
  idempotencyKey: (i) => `static-ip:${i.staticIpName}:${i.to}`,
  execute: async (input, ctx) => {
    const to = input.to === 'target' ? ctx.roles.target : ctx.roles.source;
    const from = input.to === 'target' ? ctx.roles.source : ctx.roles.target;
    if (!to || !from) throw new Error('MOVE_STATIC_IP runs inside a migration with both servers.');
    const region = to.region ?? from.region;
    if (!region) throw new Error('The servers have no Lightsail region.');
    const wanted = input.staticIpName ?? from.staticIpName ?? to.staticIpName;
    if (!wanted && !input.staticIp)
      throw new Error('No static IP name or address. Set instance.staticIpName in the profile.');
    const ls = await ctx.lightsail();
    let ip = wanted ? await ls.getStaticIp(region, wanted) : null;
    if (!ip && input.staticIp) {
      // The profile's name can be wrong while its address is right: find the static IP by address.
      ip = (await ls.listStaticIps(region)).find((s) => s.ipAddress === input.staticIp) ?? null;
      if (ip)
        ctx.log(
          `No static IP named ${wanted ?? '(none)'}; ${input.staticIp} is the static IP ${ip.name}. Set instance.staticIpName: ${ip.name} in the profile.`,
        );
    }
    if (!ip)
      throw new Error(
        input.staticIp
          ? `No static IP named ${wanted ?? '(none)'} and none with address ${input.staticIp} in ${region}. If ${input.staticIp} is the old instance's ordinary public IP rather than a Lightsail static IP, it cannot be moved: create a static IP for the new server and point DNS at it, or attach a static IP to the old server first. Nothing was moved.`
          : `Static IP ${wanted} was not found in ${region}. Nothing was moved.`,
      );
    const name = ip.name;
    if (input.staticIp && ip.ipAddress !== input.staticIp)
      throw new Error(
        `Static IP ${name} is ${ip.ipAddress}, but the plan expects ${input.staticIp}. Nothing was moved.`,
      );
    const toInst = to.instanceName ?? to.name;
    const fromInst = from.instanceName ?? from.name;
    let moved = false;
    if (ip.attachedTo === toInst) {
      ctx.log(`${ip.ipAddress} is already attached to ${toInst}.`);
    } else {
      if (ip.attachedTo && ip.attachedTo !== fromInst)
        throw new Error(
          `${ip.ipAddress} is attached to ${ip.attachedTo}, which is not part of this migration. Nothing was moved.`,
        );
      if (ip.attachedTo) {
        await ls.detachStaticIp(region, name);
        ctx.log(`Detached ${ip.ipAddress} from ${fromInst}.`);
      }
      await ls.attachStaticIp(region, name, toInst);
      ctx.log(`Attached ${ip.ipAddress} to ${toInst}.`);
      moved = true;
    }
    let inst = await ls.getInstance(region, toInst);
    for (let i = 0; i < 60 && inst?.publicIp !== ip.ipAddress; i++) {
      if (ctx.signal.aborted) throw new Error('Cancelled');
      await new Promise((r) => setTimeout(r, ls.kind === 'fake' ? 10 : 5_000));
      inst = await ls.getInstance(region, toInst);
    }
    if (inst?.publicIp !== ip.ipAddress)
      throw new Error(
        `${toInst} does not report ${ip.ipAddress} yet. Check the Lightsail console, then run the step again.`,
      );
    ctx.log(`✓ ${toInst} answers on ${ip.ipAddress}.`);
    const fromNow = await ls.getInstance(region, fromInst);
    await updateAddress(ctx, to, ip.ipAddress, name);
    await updateAddress(ctx, from, fromNow?.publicIp ?? null, null);
    return {
      output: { staticIp: ip.ipAddress, from: fromInst, to: toInst, moved },
      changes: moved ? [`Moved ${ip.ipAddress} from ${fromInst} to ${toInst}`] : [],
    };
  },
});

// ------------------------------------------------------------------ new writes

interface Fingerprint {
  fingerprint: string;
  sums: Record<string, string>;
  serverId: string;
  at: string;
}

function parseSums(b64: string | undefined): Record<string, string> {
  if (!b64) return {};
  const out: Record<string, string> = {};
  for (const line of Buffer.from(b64, 'base64').toString('utf8').split('\n')) {
    const [table, sum] = line.split('\t');
    if (table) out[table] = sum ?? '';
  }
  return out;
}

async function migrationRow(ctx: OpContext) {
  if (!ctx.roles.migrationId) return null;
  const [m] = await ctx.db
    .select()
    .from(migrations)
    .where(eq(migrations.id, ctx.roles.migrationId));
  return m ?? null;
}

export const CHECK_NEW_WRITES = defineOperation({
  id: 'CHECK_NEW_WRITES',
  title: 'Check for new writes',
  description:
    'Fingerprints every table of the app database with CHECKSUM TABLE. record: saves the fingerprint just before the new server goes live. compare: during a rollback, reports whether the app wrote anything since, and which tables changed. Reads only.',
  tier: 'read',
  kind: 'ssh',
  script: 'db-fingerprint.sh',
  input: z.object({
    database: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    baseDirectory: absPath,
    mode: z.enum(['record', 'compare']),
  }),
  output: z.object({
    fingerprint: z.string(),
    tables: z.number(),
    newWrites: z.boolean().nullable(),
    changedTables: z.array(z.string()),
  }),
  timeoutMs: 1_800_000,
  allowedPaths: [],
  privilege: 'root',
  idempotencyKey: (i, s) => `writes:${s?.id}:${i.database}:${i.mode}`,
  args: (i) => [i.database, `${i.baseDirectory}/.env`],
  parse: async (stdout, input, ctx) => {
    const r = results(stdout);
    const fingerprint = r.fingerprint ?? '';
    const sums = parseSums(r.sums);
    ctx.runState.lastSums = sums;
    let newWrites: boolean | null = null;
    let changedTables: string[] = [];
    if (input.mode === 'compare') {
      const rec = (await migrationRow(ctx))?.draft.cutoverFingerprint as Fingerprint | undefined;
      if (!rec) {
        ctx.log('No fingerprint was recorded at go-live, so new writes cannot be ruled out.');
      } else {
        newWrites = rec.fingerprint !== fingerprint;
        const names = new Set([...Object.keys(rec.sums), ...Object.keys(sums)]);
        changedTables = [...names].filter((t) => rec.sums[t] !== sums[t]).sort();
        ctx.log(
          newWrites
            ? `The app wrote to ${changedTables.length} tables after cutover: ${changedTables.join(', ')}. Reconcile them before declaring the rollback done.`
            : 'No new writes since go-live.',
        );
      }
    }
    return { fingerprint, tables: Number(r.tables ?? 0), newWrites, changedTables };
  },
  persist: async (out, input, ctx) => {
    const sums = (ctx.runState.lastSums as Record<string, string> | undefined) ?? {};
    delete ctx.runState.lastSums;
    const m = await migrationRow(ctx);
    if (!m) return;
    if (input.mode === 'record') {
      // Keep the per-table sums so a rollback can name the tables that changed.
      const rec: Fingerprint = {
        fingerprint: out.fingerprint,
        sums,
        serverId: ctx.server?.id ?? '',
        at: new Date().toISOString(),
      };
      await ctx.db
        .update(migrations)
        .set({ draft: { ...m.draft, cutoverFingerprint: rec } })
        .where(eq(migrations.id, m.id));
    } else {
      await ctx.db
        .update(migrations)
        .set({
          draft: {
            ...m.draft,
            rollbackWrites: {
              newWrites: out.newWrites,
              changedTables: out.changedTables,
              at: new Date().toISOString(),
            },
          },
        })
        .where(eq(migrations.id, m.id));
      if (out.newWrites)
        await ctx.notify({
          event: 'cutover.rolled_back',
          title: 'Rollback: the new server received writes',
          body: `Tables changed after cutover: ${out.changedTables.join(', ')}. Reconcile this data before declaring the rollback done.`,
        });
    }
  },
});

// ------------------------------------------------------------------ row counts

interface RowCounts {
  counts: Record<string, number>;
  serverId: string;
  runId: string | null;
  at: string;
}

function parseCounts(b64: string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [table, n] of Object.entries(parseSums(b64))) out[table] = Number(n);
  return out;
}

/** Tables missing on the new server, extra on it, or with a different number of rows. */
export function compareRowCounts(
  source: Record<string, number>,
  target: Record<string, number>,
): {
  missing: string[];
  extra: string[];
  different: { table: string; source: number; target: number }[];
} {
  const missing = Object.keys(source)
    .filter((t) => !(t in target))
    .sort();
  const extra = Object.keys(target)
    .filter((t) => !(t in source))
    .sort();
  const different = Object.keys(source)
    .filter((t) => t in target && source[t] !== target[t])
    .sort()
    .map((t) => ({ table: t, source: source[t]!, target: target[t]! }));
  return { missing, extra, different };
}

export const CHECK_ROW_COUNTS = defineOperation({
  id: 'CHECK_ROW_COUNTS',
  title: 'Compare database row counts',
  description:
    'Counts the rows of every table of the app database. record: on the old server, after the final backup while it is in maintenance. compare: on the new server after the restore; fails, before the static IP moves, if a table is missing or has a different number of rows. Reads only.',
  tier: 'read',
  kind: 'ssh',
  script: 'db-row-counts.sh',
  input: z.object({
    database: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    envFile: absPath.optional(),
    mode: z.enum(['record', 'compare']),
  }),
  output: z.object({
    tables: z.number(),
    rows: z.number(),
    matches: z.boolean().nullable(),
  }),
  timeoutMs: 1_800_000,
  allowedPaths: [],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `row-counts:${s?.id}:${i.database}:${i.mode}`,
  args: async (i, ctx) => [i.database, i.envFile ?? (await envFileFor(ctx.db, ctx.server!))],
  parse: async (stdout, input, ctx) => {
    const r = results(stdout);
    const counts = parseCounts(r.counts);
    const tables = Number(r.tables ?? 0);
    const rows = Number(r.rows ?? 0);
    if (input.mode === 'record') {
      ctx.runState.lastRowCounts = counts;
      ctx.log(`${tables} tables, ${rows} rows on ${ctx.server?.name ?? 'the old server'}.`);
      return { tables, rows, matches: null };
    }
    const rec = (await migrationRow(ctx))?.draft.sourceRowCounts as RowCounts | undefined;
    if (!rec || rec.runId !== ctx.runId)
      throw new Error(
        "The old server's row counts were not recorded in this go-live run, so the restored database cannot be checked. Nothing was changed.",
      );
    const { missing, extra, different } = compareRowCounts(rec.counts, counts);
    const problems = [
      ...missing.map((t) => `${t} is missing`),
      ...extra.map((t) => `${t} exists only on the new server`),
      ...different.map((d) => `${d.table} has ${d.target} rows, the old server ${d.source}`),
    ];
    if (problems.length) {
      const shown = problems.slice(0, 10).join('; ');
      const more = problems.length > 10 ? ` and ${problems.length - 10} more` : '';
      throw new Error(
        `The new server's database does not match the old one: ${shown}${more}. The static IP was not moved; roll back or restore the final dump again.`,
      );
    }
    ctx.log(`All ${tables} tables match the old server (${rows} rows).`);
    return { tables, rows, matches: true };
  },
  persist: async (_out, input, ctx) => {
    const counts = ctx.runState.lastRowCounts as Record<string, number> | undefined;
    delete ctx.runState.lastRowCounts;
    if (input.mode !== 'record' || !counts) return;
    const m = await migrationRow(ctx);
    if (!m) return;
    const rec: RowCounts = {
      counts,
      serverId: ctx.server?.id ?? '',
      runId: ctx.runId,
      at: new Date().toISOString(),
    };
    await ctx.db
      .update(migrations)
      .set({ draft: { ...m.draft, sourceRowCounts: rec } })
      .where(eq(migrations.id, m.id));
  },
});

export const cutoverOperations: AnyOperation[] = [
  MAINTENANCE_ON,
  MAINTENANCE_OFF,
  FINAL_SYNC,
  INSTALL_TLS,
  MOVE_STATIC_IP,
  CHECK_NEW_WRITES,
  CHECK_ROW_COUNTS,
];
