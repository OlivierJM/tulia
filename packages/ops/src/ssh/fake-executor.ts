/**
 * Simulated servers for the demo workspace and E2E tests (KEELSON_FAKE_INTEGRATIONS=1). Nothing
 * leaves the process: host keys are derived from the host name, discovery returns recorded reports,
 * and other scripts answer with a plausible success.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import type { ServerRow } from '../catalog/types';
import type { ExecRequest, ExecResult, RemoteExecutor, ScannedHostKey, Target } from './executor';
import { fingerprintOfBlob } from './keys';

function demoDir(): string {
  const candidates = [
    process.env.KEELSON_DEMO_DIR,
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

export class FakeExecutor implements RemoteExecutor {
  readonly kind = 'fake' as const;
  /** Every exec, for tests and the demo's run view. */
  readonly calls: { host: string; script: string; args: string[] }[] = [];

  constructor(private readonly serverFor: (host: string) => ServerRow | undefined) {}

  async scanHostKey(host: string): Promise<ScannedHostKey> {
    const blob = Buffer.concat([
      Buffer.from([0, 0, 0, 11]),
      Buffer.from('ssh-ed25519'),
      Buffer.from([0, 0, 0, 32]),
      createHash('sha256').update(`keelson-demo-host-${host}`).digest(),
    ]);
    return {
      keyType: 'ssh-ed25519',
      publicKey: `ssh-ed25519 ${blob.toString('base64')}`,
      fingerprint: fingerprintOfBlob(blob),
    };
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
      stdout = `Simulated ${script} on ${target.host}\n::change:: Simulated: ${script.replace(/\.sh$/, '')}\n`;
    }
    for (const chunk of stdout.match(/[\s\S]{1,4000}/g) ?? []) {
      req.onOutput?.(chunk, 'stdout');
      await new Promise((r) => setTimeout(r, 5));
    }
    return { code: 0, stdout, stderr: '' };
  }

  async readFile(): Promise<Readable> {
    const s = new PassThrough();
    s.end(Buffer.from('simulated file contents\n'));
    return s;
  }

  async writeFile(_t: Target, _p: string, data: Readable): Promise<void> {
    data.resume();
    await new Promise((r) => data.on('end', r));
  }
}
