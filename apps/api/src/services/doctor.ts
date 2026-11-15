/**
 * `tulia doctor` checks (Part C.3), shared by the CLI and Settings → System.
 */
import { statfsSync } from 'node:fs';
import { connections, migrationStatus } from '@tulia/db';
import type { AppContext } from '../context';

export interface DoctorCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  message: string;
  fix?: string;
}

export async function runDoctor(ctx: AppContext, workspaceId?: string): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  try {
    const res = await ctx.pool.query<{ version: string; now: Date }>(
      'SELECT version() AS version, now() AS now',
    );
    const row = res.rows[0]!;
    checks.push({
      name: 'Database',
      status: 'ok',
      message: row.version.split(',')[0] ?? 'PostgreSQL',
    });
    const skewMs = Math.abs(new Date(row.now).getTime() - Date.now());
    checks.push(
      skewMs > 5000
        ? {
            name: 'Clock',
            status: 'warn',
            message: `Clock differs from the database by ${Math.round(skewMs / 1000)} s.`,
            fix: 'Enable NTP (timedatectl set-ntp true) on the Docker host. Approvals and TOTP depend on accurate time.',
          }
        : { name: 'Clock', status: 'ok', message: `In sync with the database (${skewMs} ms).` },
    );
  } catch (err) {
    checks.push({
      name: 'Database',
      status: 'fail',
      message: (err as Error).message,
      fix: 'Check DATABASE_URL and that the postgres container is healthy (docker compose ps).',
    });
  }

  try {
    const m = await migrationStatus(ctx.pool);
    checks.push(
      m.applied === m.available
        ? { name: 'Migrations', status: 'ok', message: `${m.applied} of ${m.available} applied.` }
        : {
            name: 'Migrations',
            status: 'fail',
            message: `${m.applied} of ${m.available} applied.`,
            fix: 'Run `tulia migrate` or restart the container.',
          },
    );
  } catch (err) {
    checks.push({
      name: 'Migrations',
      status: 'fail',
      message: (err as Error).message,
      fix: 'Run `tulia migrate`.',
    });
  }

  try {
    const probe = 'tulia-doctor-probe';
    const ok = (await ctx.vault.decrypt(await ctx.vault.encrypt(probe))) === probe;
    checks.push(
      ok
        ? { name: 'Master key', status: 'ok', message: 'Encrypts and decrypts.' }
        : { name: 'Master key', status: 'fail', message: 'Round trip failed.' },
    );
  } catch (err) {
    checks.push({
      name: 'Master key',
      status: 'fail',
      message: (err as Error).message,
      fix: 'Restore master.key in the data volume or set TULIA_MASTER_KEY.',
    });
  }

  if (workspaceId) {
    const rows = await ctx.db.select().from(connections);
    for (const kind of ['aws', 'github'] as const) {
      const row = rows.find((r) => r.kind === kind && r.workspaceId === workspaceId);
      const label = kind === 'aws' ? 'AWS connection' : 'GitHub connection';
      if (!row) {
        checks.push({
          name: label,
          status: 'warn',
          message: 'Not connected.',
          fix: `Connect ${kind === 'aws' ? 'AWS' : 'GitHub'} in Settings → Connections.`,
        });
      } else if (row.status !== 'connected') {
        checks.push({
          name: label,
          status: 'fail',
          message: row.lastTestMessage ?? 'Last test failed.',
          fix: 'Open Settings → Connections and test again.',
        });
      } else {
        checks.push({ name: label, status: 'ok', message: row.lastTestMessage ?? 'Connected.' });
      }
    }
  }

  try {
    const s = statfsSync(ctx.config.TULIA_DATA_DIR);
    const freeGb = (s.bavail * s.bsize) / 1024 ** 3;
    checks.push(
      freeGb < 1
        ? {
            name: 'Disk space',
            status: 'warn',
            message: `${freeGb.toFixed(1)} GB free in the data directory.`,
            fix: 'Free space on the Docker host; transfers stream through the worker.',
          }
        : {
            name: 'Disk space',
            status: 'ok',
            message: `${freeGb.toFixed(1)} GB free in the data directory.`,
          },
    );
  } catch (err) {
    checks.push({ name: 'Disk space', status: 'warn', message: (err as Error).message });
  }

  checks.push(
    ctx.config.TULIA_ALLOW_REMOTE === '1'
      ? {
          name: 'Remote operations',
          status: 'ok',
          message:
            'Enabled (TULIA_ALLOW_REMOTE=1). Servers must also be listed under Allowed servers (Settings → Workspace).',
        }
      : {
          name: 'Remote operations',
          status: 'warn',
          message: 'Disabled. Tulia will not connect to real servers.',
          fix: 'Set TULIA_ALLOW_REMOTE=1 when you are ready to run operations on real servers.',
        },
  );
  return checks;
}
