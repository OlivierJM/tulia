/**
 * Restore and permissions (Part F Phase 6, G.4, G.5, G.7).
 */
import { z } from 'zod';
import { type BackupArtifact, envTransforms } from './backup';
import { dbPasswordSecretName } from './provision';
import { results } from './results';
import { type AnyOperation, defineOperation, type OpContext } from './types';

const absPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]*$/)
  .refine((p) => !p.includes('..') && !p.endsWith('/'));
const unixName = z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/);

interface Transferred {
  path: string;
  sha256: string;
  bytes: number;
  tables?: number;
}

function transferred(ctx: OpContext): Record<string, Transferred> {
  const t = (ctx.runState.transferred as Record<string, Transferred> | undefined) ?? {};
  // Backups taken on the new server itself (rollback test deploys) need no transfer.
  const b = (ctx.runState.backups as Record<string, BackupArtifact> | undefined) ?? {};
  for (const [k, v] of Object.entries(b))
    if (!t[k] && v.serverId === ctx.server?.id)
      t[k] = {
        path: v.path,
        sha256: v.sha256,
        bytes: v.bytes,
        ...(v.tables !== undefined ? { tables: v.tables } : {}),
      };
  return t;
}

export const RESTORE_DATABASE = defineOperation({
  id: 'RESTORE_DATABASE',
  title: 'Restore the database',
  description:
    'Loads the verified, transferred dump into the named database on the new server, after saving its current contents to /var/backups/tulia/pre-restore. Overwrites that database, so each run needs its own approval.',
  tier: 'destructive',
  kind: 'ssh',
  script: 'restore-database.sh',
  input: z.object({ database: z.string().regex(/^[A-Za-z0-9_]{1,64}$/) }),
  output: z.object({ tables: z.number(), previous: z.string().nullable() }),
  timeoutMs: 3_600_000,
  allowedPaths: ['/var/lib/mysql', '/var/backups/tulia/pre-restore'],
  privilege: 'root',
  rollback: 'RESTORE_DATABASE',
  idempotencyKey: (i, s) => `restore-db:${s?.id}:${i.database}`,
  args: (i, ctx) => {
    const d = transferred(ctx).database;
    if (!d)
      throw new Error(
        'No transferred database dump in this run. Run BACKUP_DATABASE, VERIFY_BACKUP and TRANSFER_ARTIFACT first.',
      );
    return [d.path, d.sha256, i.database, String(d.tables ?? 0)];
  },
  parse: (stdout) => {
    const r = results(stdout);
    return { tables: Number(r.tables ?? 0), previous: r.previous ?? null };
  },
});

export const RESTORE_RELEASE = defineOperation({
  id: 'RESTORE_RELEASE',
  title: 'Restore the release',
  description:
    "Creates releases/1 from the old server's current code with its public/uploads, restores storage/app into the base directory, links .env and storage like the deploy script does, then points current at releases/1. Never creates deployment-currently-running.",
  tier: 'additive',
  kind: 'ssh',
  script: 'restore-release.sh',
  input: z.object({
    baseDirectory: absPath,
    sourceRelease: z.string().nullable().optional(),
    owner: unixName.default('deploy'),
    group: unixName.default('www-data'),
  }),
  output: z.object({ current: z.string(), uploads: z.number() }),
  timeoutMs: 3_600_000,
  allowedPaths: ['/var/www'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `restore-release:${s?.id}:${i.baseDirectory}`,
  args: (i, ctx) => {
    const t = transferred(ctx);
    if (!t.release || !t.files)
      throw new Error(
        'No transferred release and files archives in this run. Run BACKUP_FILES and TRANSFER_ARTIFACT first.',
      );
    return [
      i.baseDirectory,
      t.release.path,
      t.release.sha256,
      t.files.path,
      t.files.sha256,
      i.owner,
      i.group,
    ];
  },
  parse: (stdout) => {
    const r = results(stdout);
    return { current: r.current ?? '', uploads: Number(r.uploads ?? 0) };
  },
});

export const APPLY_PERMISSIONS = defineOperation({
  id: 'APPLY_PERMISSIONS',
  title: 'Apply permissions',
  description:
    'Sets owner deploy:www-data, directories 2775 (setgid), files 664, default ACLs on storage and bootstrap/cache, and .env 640. Fixes restored storage explicitly because the deploy hook only fixes an empty storage directory.',
  tier: 'additive',
  kind: 'ssh',
  script: 'apply-permissions.sh',
  input: z.object({ baseDirectory: absPath, owner: unixName, group: unixName }),
  output: z.object({ envMode: z.string() }),
  timeoutMs: 1_800_000,
  allowedPaths: ['/var/www'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `permissions:${s?.id}:${i.baseDirectory}`,
  args: (i) => [i.baseDirectory, i.owner, i.group],
  parse: (stdout) => {
    const mode = results(stdout).env_mode ?? 'missing';
    if (mode !== '640') throw new Error(`.env mode is ${mode}, expected 640.`);
    return { envMode: mode };
  },
});

export const HEALTH_CHECK = defineOperation({
  id: 'HEALTH_CHECK',
  title: 'Health check',
  description:
    'Checks Nginx, PHP-FPM (running as the web user) and MariaDB, runs artisan about as the web user, requests HTTPS through --resolve to this server, checks the app reaches its database, and the deploy hook prerequisites: acl, the deploy user in the web group, the web user in exactly one group, 0775 storage directories, no deploy lock and writable storage.',
  tier: 'read',
  kind: 'ssh',
  script: 'health-check.sh',
  input: z.object({
    domain: z.string().regex(/^[a-z0-9.-]+$/),
    phpExecutable: z.string().regex(/^(php[0-9.]*|\/[A-Za-z0-9._/-]+\/php[0-9.]*)$/),
    baseDirectory: absPath,
    webUser: unixName.default('www-data'),
    deployUser: unixName.default('deploy'),
    /** full after restore; monitor adds log errors, disk and certificate expiry; site is the old server's basics. */
    scope: z.enum(['full', 'monitor', 'site']).default('full'),
  }),
  output: z.object({
    healthy: z.boolean(),
    checks: z.record(z.string(), z.boolean()),
    metrics: z.record(z.string(), z.number()),
  }),
  timeoutMs: 300_000,
  allowedPaths: [],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `health:${s?.id}:${i.domain}`,
  args: (i) => [i.domain, i.phpExecutable, i.baseDirectory, i.webUser, i.deployUser, i.scope],
  parse: (stdout) => {
    const r = results(stdout);
    const checks = Object.fromEntries(
      Object.entries(r)
        .filter(([k]) => k.startsWith('check_'))
        .map(([k, v]) => [k.slice(6), v === '1']),
    );
    const metrics = Object.fromEntries(
      ['error_lines', 'disk_pct', 'cert_days']
        .filter((k) => r[k] !== undefined && r[k] !== '')
        .map((k) => [k, Number(r[k])]),
    );
    return { healthy: r.healthy === '1', checks, metrics };
  },
});

// ------------------------------------------------------------------ .env builder (G.7)

export interface EnvBuildOptions {
  database: string;
  appUser: string;
  password: string;
  baseDirectory: string;
  sourceBaseDirectory?: string | undefined;
}

/**
 * Builds the .env for the new server from the old server's (G.7): APP_DEBUG=false; duplicate keys removed keeping the
 * first value (phpdotenv uses the first); DB_DATABASE trimmed and set; DB_USERNAME/DB_PASSWORD set to
 * the new least-privilege user; Bitnami paths rewritten; APP_KEY kept. Changes are reported by key
 * name only.
 */
export function buildTargetEnv(
  source: string,
  o: EnvBuildOptions,
): { content: string; changes: string[] } {
  const changes: string[] = [];
  const seen = new Set<string>();
  const out: string[] = [];
  const quote = (v: string) => (/[\s#"'$`\\]/.test(v) ? `"${v.replace(/(["\\$`])/g, '\\$1')}"` : v);
  const set: Record<string, string> = {
    APP_DEBUG: 'false',
    DB_DATABASE: o.database,
    DB_USERNAME: o.appUser,
    DB_PASSWORD: o.password,
  };
  for (const line of source.replace(/\r\n/g, '\n').split('\n')) {
    const m = /^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) {
      out.push(line);
      continue;
    }
    const key = m[2]!;
    if (seen.has(key)) {
      changes.push(`${key} duplicate line removed (the first value is kept, as today)`);
      continue;
    }
    seen.add(key);
    const raw = m[3]!;
    if (key in set) {
      const current = raw.trim().replace(/^["']|["']$/g, '');
      if (current !== set[key] || raw !== raw.trim()) {
        const why =
          key === 'DB_PASSWORD'
            ? 'set to the new app user password'
            : current === set[key]
              ? 'trimmed'
              : 'updated';
        changes.push(`${key} ${why}`);
      }
      out.push(`${key}=${quote(set[key]!)}`);
      continue;
    }
    if (o.sourceBaseDirectory && raw.includes(o.sourceBaseDirectory)) {
      out.push(`${key}=${raw.split(o.sourceBaseDirectory).join(o.baseDirectory)}`);
      changes.push(`${key} now uses ${o.baseDirectory} instead of ${o.sourceBaseDirectory}`);
      continue;
    }
    if (raw.includes('/opt/bitnami'))
      changes.push(`${key} still references /opt/bitnami; check it after the restore`);
    out.push(line);
  }
  for (const key of Object.keys(set)) {
    if (!seen.has(key)) {
      out.push(`${key}=${quote(set[key]!)}`);
      changes.push(`${key} added`);
    }
  }
  return { content: `${out.join('\n').replace(/\n+$/, '')}\n`, changes };
}

envTransforms['env-target'] = async (env, ctx) => {
  const opts = (ctx.runState.envOptions ?? {}) as Partial<EnvBuildOptions>;
  if (!ctx.server) throw new Error('No target server');
  const database = opts.database;
  const appUser = opts.appUser;
  if (!database || !appUser || !opts.baseDirectory)
    throw new Error(
      "The .env builder needs the new server's database, app user and base directory.",
    );
  const password = await ctx.secret(dbPasswordSecretName(ctx.server.name, appUser));
  return buildTargetEnv(env, {
    database,
    appUser,
    password,
    baseDirectory: opts.baseDirectory,
    sourceBaseDirectory: opts.sourceBaseDirectory,
  });
};

export const restoreOperations: AnyOperation[] = [
  RESTORE_DATABASE,
  RESTORE_RELEASE,
  APPLY_PERMISSIONS,
  HEALTH_CHECK,
];
