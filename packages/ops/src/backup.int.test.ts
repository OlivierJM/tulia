import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backups, runEvents, runSteps, runs, servers } from '@tulia/db';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type SshContainer, startSshContainer } from './testing';
import { type OpsHarness, startOpsHarness } from './testing-env';

let source: SshContainer;
let target: SshContainer;
let h: OpsHarness;
const started = Date.now();
const SECRETS = [
  'fixture-db-password-9f8e7d',
  'fixture-gmail-app-password',
  'fixture-jwt-secret-value-0123456789',
];

const sourceFingerprint = async () =>
  (
    await source.sh(
      "cd /opt/bitnami/nginx/html && find . -type f -not -path './storage/logs/*' -print0 | sort -z | xargs -0 sha256sum | sha256sum; mysql -N -e 'CHECKSUM TABLE sekela.users, sekela.sessions, sekela.migrations'",
    )
  ).output;

async function stepsOf(runId: string) {
  return h.t.db
    .select()
    .from(runSteps)
    .where(eq(runSteps.runId, runId))
    .orderBy(asc(runSteps.position));
}

let before = '';
let backupState: Record<string, unknown> = {};

beforeAll(async () => {
  [source, target] = await Promise.all([
    startSshContainer('bitnami-source'),
    startSshContainer('ubuntu-target'),
  ]);
  // An incompressible 24 MB upload makes the archive large enough to interrupt mid-transfer.
  await source.sh(
    'head -c 25165824 /dev/urandom > /opt/bitnami/nginx/html/releases/1113/public/uploads/big.bin && chown bitnami:daemon /opt/bitnami/nginx/html/releases/1113/public/uploads/big.bin',
  );
  await target.sh(
    'apt-get install -y -q mariadb-client >/dev/null 2>&1 || true; getent group www-data || groupadd www-data',
  );
  h = await startOpsHarness(
    { 'sekela-staging-bitnami': source, 'sekela-staging': target },
    { source: 'sekela-staging-bitnami', target: 'sekela-staging' },
  );
  before = await sourceFingerprint();
}, 900_000);

afterAll(async () => {
  await Promise.all([h?.stop(), source?.stop(), target?.stop()]);
});

describe('backup and transfer (Phase 4 acceptance)', () => {
  it('backs up the database and files and verifies them with a scratch restore', async () => {
    const src = h.serverIds['sekela-staging-bitnami']!;
    const r = await h.run('Backup', [
      {
        stepKey: 'db',
        operationId: 'BACKUP_DATABASE',
        serverId: src,
        input: { database: 'sekela' },
      },
      {
        stepKey: 'files',
        operationId: 'BACKUP_FILES',
        serverId: src,
        input: { baseDirectory: '/opt/bitnami/nginx/html' },
      },
      { stepKey: 'verify', operationId: 'VERIFY_BACKUP', serverId: src, input: {} },
    ]);
    const steps = await stepsOf(r.id);
    expect(r.state, steps.map((s) => s.error).join(' | ')).toBe('succeeded');
    expect(steps[2]!.output).toContain('restore test table count');
    const rows = await h.t.db.select().from(backups);
    expect(rows.map((b) => b.kind).sort()).toEqual(['database', 'files', 'release']);
    expect(rows.every((b) => b.verifiedAt)).toBe(true);
    const files = rows.find((b) => b.kind === 'files')!;
    const listing = await source.sh(
      `tar -tzf ${files.location.split(':').pop()} | grep -c backups || true`,
    );
    expect(listing.output.trim()).toBe('0');
    const [run] = await h.t.db.select().from(runs).where(eq(runs.id, r.id));
    backupState = (run!.summary.state as Record<string, unknown>) ?? {};
  });

  it('resumes a transfer that was killed mid-way and verifies the checksum', async () => {
    const tgt = h.serverIds['sekela-staging']!;
    const first = await h.run(
      'Transfer',
      [{ stepKey: 'transfer', operationId: 'TRANSFER_ARTIFACT', serverId: tgt, input: {} }],
      backupState,
    );
    expect(first.state).toBe('succeeded');
    // A transfer killed mid-way leaves a partial file behind: cut the copy to 40 %.
    const path = (await target.sh('ls /var/backups/tulia/incoming/*-files.tar.gz')).output.trim();
    const full = Number((await target.sh(`stat -c %s ${path}`)).output.trim());
    await target.sh(`truncate -s ${Math.floor(full * 0.4)} ${path}`);

    const second = await h.run(
      'Transfer again',
      [{ stepKey: 'transfer', operationId: 'TRANSFER_ARTIFACT', serverId: tgt, input: {} }],
      backupState,
    );
    const [step] = await stepsOf(second.id);
    expect(second.state, step?.error ?? '').toBe('succeeded');
    const files = (step!.result as { files: { kind: string; resumedFrom: number }[] }).files;
    expect(files.find((f) => f.kind === 'files')!.resumedFrom).toBe(Math.floor(full * 0.4));
    expect(files.find((f) => f.kind === 'database')!.resumedFrom).toBeGreaterThan(0); // already complete: skipped
    expect(step!.output).toMatch(/Resuming .*files\.tar\.gz/);
    expect(Number((await target.sh(`stat -c %s ${path}`)).output.trim())).toBe(full);
  });

  it('rejects a corrupted partial copy and resends it', async () => {
    const tgt = h.serverIds['sekela-staging']!;
    const path = (await target.sh('ls /var/backups/tulia/incoming/*-files.tar.gz')).output.trim();
    const full = Number((await target.sh(`stat -c %s ${path}`)).output.trim());
    // Corrupt the first bytes of a partial copy: resuming appends good data, so the checksum fails.
    await target.sh(
      `truncate -s ${Math.floor(full / 2)} ${path} && printf 'XXXX' | dd of=${path} conv=notrunc 2>/dev/null`,
    );
    const r = await h.run(
      'Transfer corrupted',
      [{ stepKey: 'transfer', operationId: 'TRANSFER_ARTIFACT', serverId: tgt, input: {} }],
      backupState,
    );
    const [step] = await stepsOf(r.id);
    // Attempt 1 catches the mismatch; the automatic retry resends from scratch and verifies.
    expect(r.state).toBe('succeeded');
    expect(step!.attempt).toBe(2);
    const events = await h.t.db.select().from(runEvents).where(eq(runEvents.runId, r.id));
    expect(JSON.stringify(events)).toContain('Checksum mismatch');
  });

  it('refuses a dump that would not fit on the disk', async () => {
    const backup = (title: string) =>
      h.run(title, [
        {
          stepKey: 'db',
          operationId: 'BACKUP_DATABASE',
          serverId: h.serverIds['sekela-staging-bitnami']!,
          input: { database: 'sekela', checkSpace: true },
        },
      ]);
    const ok = await backup('Enough space');
    expect(ok.state, (await stepsOf(ok.id))[0]?.error ?? '').toBe('succeeded');
    // A df that reports 1 MB free, first on root's PATH.
    await source.sh(
      "printf '#!/bin/sh\\necho Filesystem\\necho disk 9 8 1048576 99%% /\\n' > /usr/local/sbin/df && chmod 755 /usr/local/sbin/df",
    );
    try {
      const r = await backup('Disk full');
      expect(r.state).toBe('failed');
      expect((await stepsOf(r.id))[0]!.error).toContain('Not enough free disk space');
    } finally {
      await source.sh('rm /usr/local/sbin/df');
    }
  });

  it('opens a backup for download only while it matches its checksum', async () => {
    const [server] = await h.t.db
      .select()
      .from(servers)
      .where(eq(servers.id, h.serverIds['sekela-staging-bitnami']!));
    const { path, sha256 } = (backupState.backups as { database: { path: string; sha256: string } })
      .database;
    const file = await h.engine.findBackup(server!, { path, sha256 });
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const c of await file!.open()) {
      hash.update(c as Buffer);
      bytes += (c as Buffer).length;
    }
    expect(hash.digest('hex')).toBe(sha256);
    expect(bytes).toBe(file!.bytes);
    expect(await h.engine.findBackup(server!, { path, sha256: 'f'.repeat(64) })).toBeNull();
    expect(await h.engine.findBackup(server!, { path: `${path}.gone`, sha256 })).toBeNull();
  });

  it('fails verification of a corrupted backup', async () => {
    const dump = (backupState.backups as { database: { path: string } }).database.path;
    await source.sh(`cp ${dump} /tmp/dump.keep && printf 'x' >> ${dump}`);
    const r = await h.run(
      'Verify corrupted',
      [
        {
          stepKey: 'verify',
          operationId: 'VERIFY_BACKUP',
          serverId: h.serverIds['sekela-staging-bitnami']!,
          input: {},
        },
      ],
      backupState,
    );
    const [step] = await stepsOf(r.id);
    expect(r.state).toBe('failed');
    expect(step!.output).toContain('✗ database dump checksum');
    await source.sh(`mv /tmp/dump.keep ${dump}`);
  });

  it('moves the .env in memory with mode and owner, and never writes it to the worker', async () => {
    const r = await h.run('Secret', [
      {
        stepKey: 'env',
        operationId: 'TRANSFER_SECRET',
        serverId: h.serverIds['sekela-staging']!,
        input: {
          kind: 'env',
          sourcePath: '/opt/bitnami/nginx/html/.env',
          path: '/var/www/sekela/.env',
          mode: '640',
          owner: 'root:www-data',
        },
      },
    ]);
    const [step] = await stepsOf(r.id);
    expect(r.state, step?.error ?? '').toBe('succeeded');
    const stat = await target.sh(
      'stat -c "%a %U:%G" /var/www/sekela/.env; grep -c DB_PASSWORD /var/www/sekela/.env',
    );
    expect(stat.output).toContain('640 root:www-data');
    for (const s of SECRETS) expect(step!.output).not.toContain(s);
    // Nothing the worker wrote since the test started contains a secret.
    const scan = (dir: string, depth = 0): string[] => {
      if (depth > 4) return [];
      let found: string[] = [];
      for (const name of (() => {
        try {
          return readdirSync(dir);
        } catch {
          return [];
        }
      })()) {
        const p = join(dir, name);
        let st: ReturnType<typeof statSync>;
        try {
          st = statSync(p);
        } catch {
          continue;
        }
        if (st.isDirectory()) found = found.concat(scan(p, depth + 1));
        else if (st.isFile() && st.mtimeMs >= started && st.size < 5_000_000) {
          const text = (() => {
            try {
              return readFileSync(p, 'utf8');
            } catch {
              return '';
            }
          })();
          if (SECRETS.some((s) => text.includes(s))) found.push(p);
        }
      }
      return found;
    };
    expect(scan(tmpdir())).toEqual([]);
  });

  it('left the old server untouched', async () => {
    expect(await sourceFingerprint()).toBe(before);
  });
});
