/**
 * Simulated servers for the demo workspace and E2E tests (TULIA_FAKE_INTEGRATIONS=1). Nothing
 * leaves the process: host keys are derived from the host name, discovery returns recorded reports,
 * and other scripts answer with a plausible success.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { fakeHostKey } from '@tulia/integrations';
import type { ServerRow } from '../catalog/types';
import type { ExecRequest, ExecResult, RemoteExecutor, ScannedHostKey, Target } from './executor';

export function demoDir(): string {
  const candidates = [
    process.env.TULIA_DEMO_DIR,
    resolve(import.meta.dirname, 'demo'),
    resolve(import.meta.dirname, '../../demo'),
  ].filter((p): p is string => Boolean(p));
  for (const d of candidates) if (existsSync(join(d, 'bitnami-source.txt'))) return d;
  throw new Error('Demo discovery reports not found');
}

let bitnami: string | undefined;
function bitnamiReport(): string {
  bitnami ??= readFileSync(join(demoDir(), 'bitnami-source.txt'), 'utf8');
  return bitnami;
}

/** Keeps only some numbered sections of a report. */
function keepSections(report: string, keep: string[]): string {
  const parts = report.split(/(?=^={10,} )/m);
  return parts.filter((p) => keep.some((k) => p.startsWith(`==================== ${k}.`))).join('');
}

/** A clean Ubuntu + PHP-FPM server derived from the recorded report (no app, no drift). */
function ubuntuReport(server: ServerRow): string {
  const php = server.phpVersion ?? '8.3.36';
  const minor = php.split('.').slice(0, 2).join('.');
  return keepSections(bitnamiReport(), ['0', '1', '3', '3b', '4', '12'])
    .replace(/PRETTY_NAME="Debian GNU\/Linux 11 \(bullseye\)"/, 'PRETTY_NAME="Ubuntu 24.04.3 LTS"')
    .replace(/^VERSION_ID="11"$/m, 'VERSION_ID="24.04"')
    .replace(/^ID=debian$/m, 'ID=ubuntu')
    .replace(/PHP 8\.1\.\d+/g, `PHP ${php}`)
    .replace(/\/etc\/php\/8\.1/g, `/etc/php/${minor}`)
    .replace(/\/opt\/bitnami\/php\/var\/run\/www\.sock/g, `/run/php/php${minor}-fpm.sock`)
    .replace(/\/opt\/bitnami\/nginx\/html/g, `/var/www/${server.name}`)
    .replace(/= daemon$/gm, '= www-data')
    .replace(/web user:\s+daemon/, 'web user:        www-data')
    .replace(/app owner:\s+bitnami/, 'app owner:       deploy');
}

const SCRIPT_NAME = /^# ---- ([\w.-]+\.sh)$/m;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Plausible structured results for simulated scripts (demo workspace and E2E only). */
const SIMULATED_RESULTS: Record<string, (args: string[]) => Record<string, string | number>> = {
  'provision-base.sh': () => ({ ufw: 'Status: active', ram_mb: 2048 }),
  'install-php.sh': (a) => ({
    version: a[0] === '8.4' ? '8.4.27' : a[0] === '8.5' ? '8.5.12' : '8.3.36',
    fpm_running: 1,
  }),
  'php-set-default.sh': (a) => ({
    version: a[0] === '8.4' ? '8.4.27' : a[0] === '8.5' ? '8.5.12' : `${a[0]}.36`,
    previous: '/usr/bin/php8.3',
  }),
  'php-remove-branch.sh': (a) => ({ removed: `php${a[0]}-cli php${a[0]}-common` }),
  'install-database.sh': () => ({ version: '10.11.14-MariaDB-0ubuntu0.24.04.1' }),
  'create-deploy-user.sh': (a) => ({ web_user_groups: 1, groups: `${a[0]} ${a[1]}` }),
  'write-sudoers.sh': () => ({ lines: 2 }),
  'write-nginx-site.sh': () => ({ nginx_ok: 1 }),
  'install-scheduler.sh': () => ({ enabled: 0 }),
  'ipsec.sh': (a): Record<string, string | number> =>
    a[0] === 'configure'
      ? { snat_rules: (a[4] ?? '').split(',').filter(Boolean).length, configured: 1 }
      : a[0] === 'check'
        ? { check_sa: a[5] === '1' ? 1 : 0, check_tcp_0: 1, snat_rules: 1, healthy: 1 }
        : { snat_rules: 0, configured: 0 },
  'maintenance.sh': (a) => ({ down: a[1] === 'on' ? 1 : 0 }),
  'sync-files.sh': (a): Record<string, string | number> =>
    a[0] === 'manifest'
      ? { path: `${a[2]}/target-manifest.tsv`, files: 2_412 }
      : a[0] === 'pack'
        ? {
            files: 37,
            path: `${a[2]}/final-sync.tar.gz`,
            sha256: sha(`final-sync-${a[2]}`),
            bytes: 3_145_728,
          }
        : { files: 37 },
  'tls.sh': (a) => ({
    not_after: 'Jan 10 12:00:00 2027 GMT',
    issuer: a[0] === 'certbot' ? "C=US, O=Let's Encrypt, CN=R11" : "C=US, O=Let's Encrypt, CN=R10",
  }),
  'db-fingerprint.sh': () => ({
    tables: 153,
    fingerprint: sha('sekela-db'),
    sums: Buffer.from('users\t1029384756\nposts\t5647382910\n').toString('base64'),
  }),
  'compare-servers.sh': (a): Record<string, string | number> => {
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    if (a[0] === 'sample') return { paths: b64('/api/schools\n/api/verify_payment\n') };
    if (a[0] === 'http')
      return {
        responses: b64(
          a
            .slice(3)
            .map((p) => `${p}\t200\t1024\tapplication/json\t\n`)
            .join(''),
        ),
      };
    if (a[0] === 'files') return { uploads: '2412\t155189248', storage_app: '10\t20480' };
    return { keys: b64('APP_KEY\nDB_HOST\nDB_PASSWORD\n'), empty: '' };
  },
  'db-row-counts.sh': () => ({
    tables: 153,
    rows: 48_213,
    counts: Buffer.from('posts\t12403\nusers\t35810\n').toString('base64'),
  }),
  'backup-database.sh': (a) => ({
    path: `${a[2]}/database.sql.gz`,
    sha256: sha(`db-${a[0]}`),
    bytes: 7_340_032,
    tables: 153,
    database: a[0] ?? '',
  }),
  'backup-files.sh': (a) => ({
    path: `${a[1]}/files.tar.gz`,
    sha256: sha(`files-${a[0]}`),
    bytes: 155_189_248,
    files: 2_412,
    release_path: `${a[1]}/release.tar.gz`,
    release_sha256: sha(`release-${a[0]}`),
    release_bytes: 48_234_496,
    release_name: '1113',
  }),
  'prepare-dir.sh': () => ({}),
  'write-secret.sh': () => ({}),
  'restore-database.sh': () => ({ tables: 153 }),
  'restore-release.sh': () => ({ current: 'releases/1', uploads: 2_412 }),
  'apply-permissions.sh': () => ({ env_mode: '640' }),
  'fpm-reloads.sh': () => ({ reloads: 0 }),
  'newest-release.sh': () => ({ newest: 1 }),
  'rehearsal-checks.sh': () => ({
    check_current_newest: 1,
    check_new_release: 1,
    check_fpm_reloaded: 1,
    check_release_count: 1,
    check_storage_perms: 1,
    check_env_mode: 1,
    check_env_database: 1,
    check_deploy_group: 1,
    newest: 2,
    passed: 1,
  }),
  'health-check.sh': (a) => ({
    check_nginx: 1,
    check_fpm: 1,
    check_fpm_user: 1,
    check_db_running: 1,
    check_artisan: 1,
    check_https: 1,
    check_db_app: 1,
    check_acl: 1,
    check_deploy_group: 1,
    check_web_groups: 1,
    check_fs_perms: 1,
    check_no_lock: 1,
    check_storage_writable: 1,
    ...(a[5] === 'monitor'
      ? {
          check_log_errors: 1,
          check_disk: 1,
          check_cert: 1,
          error_lines: 2,
          disk_pct: 41,
          cert_days: 59,
        }
      : {}),
    healthy: 1,
  }),
  'verify-backup.sh': () => ({ verified: 1, restoredTables: 153, files: 2_412 }),
  'file-info.sh': () => ({ exists: 0, bytes: 0 }),
};

export class FakeExecutor implements RemoteExecutor {
  readonly kind = 'fake' as const;
  /** Every exec, for tests and the demo's run view. */
  readonly calls: { host: string; script: string; args: string[] }[] = [];

  constructor(private readonly serverFor: (host: string) => ServerRow | undefined) {}

  async scanHostKey(host: string): Promise<ScannedHostKey> {
    return fakeHostKey(host);
  }

  async exec(target: Target, req: ExecRequest): Promise<ExecResult> {
    const script = SCRIPT_NAME.exec(req.script)?.[1] ?? 'unknown.sh';
    this.calls.push({ host: target.host, script, args: req.args });
    const server = this.serverFor(target.host);
    let stdout: string;
    if (script.startsWith('discover-')) {
      const isBitnami = Boolean(
        server && (/bitnami/i.test(server.blueprint ?? '') || server.sshUser === 'bitnami'),
      );
      const full = isBitnami ? bitnamiReport() : server ? ubuntuReport(server) : bitnamiReport();
      const sections: Record<string, string[]> = {
        'discover-server.sh': ['0', '1', '1b', '2', '11', '12', '13', '14'],
        'discover-runtime.sh': ['0', '3', '3b', '4', '4b', '9'],
        'discover-app.sh': ['0', '5', '5b', '5c', '6', '7', '7b', '7c', '7d'],
        'discover-pipeline.sh': ['0', '8', '8b', '10', '10b', '11'],
      };
      stdout = keepSections(full, sections[script] ?? []);
    } else {
      let extra: Record<string, string | number> = (SIMULATED_RESULTS[script] ?? (() => ({})))(
        req.args,
      );
      if (script === 'toggle-scheduler.sh') {
        const key = server?.id ?? target.host;
        if (!this.schedulers.has(key))
          this.schedulers.set(
            key,
            Boolean(
              server && (/bitnami/i.test(server.blueprint ?? '') || server.sshUser === 'bitnami'),
            ),
          );
        if (req.args[1] === 'on' || req.args[1] === 'off') {
          this.schedulers.set(key, req.args[1] === 'on');
          this.schedulerLog.push({ serverId: key, on: req.args[1] === 'on' });
        }
        extra = { active: this.schedulers.get(key) ? 1 : 0 };
      }
      if (script === 'file-info.sh') {
        const f = this.files.get(req.args[0] ?? '');
        extra = f
          ? { exists: 1, bytes: f.bytes, ...(req.args[1] === 'sha' ? { sha256: f.sha256 } : {}) }
          : { exists: 0, bytes: 0 };
      }
      for (const key of ['path', 'release_path']) {
        const p = extra[key];
        const sum = extra[key === 'path' ? 'sha256' : 'release_sha256'];
        const size = extra[key === 'path' ? 'bytes' : 'release_bytes'];
        if (typeof p === 'string' && typeof sum === 'string')
          this.files.set(p, { sha256: sum, bytes: Number(size ?? 0) });
      }
      stdout = `Simulated ${script} on ${target.host}\n::change:: Simulated: ${script.replace(/\.sh$/, '')}\n${Object.entries(
        extra,
      )
        .map(([k, v]) => `::result:: ${k}=${v}\n`)
        .join('')}`;
    }
    for (const chunk of stdout.match(/[\s\S]{1,4000}/g) ?? []) {
      req.onOutput?.(chunk, 'stdout');
      await new Promise((r) => setTimeout(r, 5));
    }
    return { code: 0, stdout, stderr: '' };
  }

  /** Simulated scheduler per server id: true while schedule:run is active (the Bitnami source starts on). */
  readonly schedulers = new Map<string, boolean>();
  readonly schedulerLog: { serverId: string; on: boolean }[] = [];

  /** Simulated files: path → { sha256, bytes } (backups, transferred copies). */
  readonly files = new Map<string, { sha256: string; bytes: number }>();

  async readFile(_t: Target, path: string): Promise<Readable> {
    const s = new PassThrough();
    const f = this.files.get(path);
    s.end(Buffer.from(f ? `tulia-sim:${f.sha256}:${f.bytes}` : 'simulated file contents\n'));
    return s;
  }

  async writeFile(_t: Target, path: string, data: Readable): Promise<void> {
    let text = '';
    for await (const c of data) text += c.toString();
    const m = /^tulia-sim:([0-9a-f]{64}):(\d+)$/.exec(text);
    if (m) this.files.set(path, { sha256: m[1]!, bytes: Number(m[2]) });
  }
}

/** The Sekela app repository files used by the fake GitHub (demo workspace). */
export function demoRepoFiles(): Record<string, string> {
  const root = join(demoDir(), 'sekela_backend');
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(root, p)] = readFileSync(p, 'utf8');
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}
