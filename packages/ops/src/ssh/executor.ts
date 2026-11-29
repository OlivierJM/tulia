/**
 * Remote execution over SSH (ssh2) with host-key pinning (Part B.3 #3), keepalive and timeouts.
 * Scripts are sent on stdin to `bash -s --` with positional arguments that are single-quoted, so no
 * input is ever interpreted as shell code.
 */
import { PassThrough, Readable, type Writable } from 'node:stream';
import ssh2 from 'ssh2';
import { fingerprintOfBlob } from './keys';

export interface Target {
  host: string;
  port: number;
  username: string;
  privateKey: string;
  /** Pinned `SHA256:` fingerprint. Connections to any other key are refused. */
  hostKeyFingerprint: string;
}

export interface ExecRequest {
  script: string;
  args: string[];
  stdin?: string | Buffer;
  timeoutMs: number;
  sudo: boolean;
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  signal?: AbortSignal;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ScannedHostKey {
  keyType: string;
  publicKey: string;
  fingerprint: string;
}

export interface RemoteExecutor {
  readonly kind: 'ssh' | 'fake';
  scanHostKey(host: string, port: number): Promise<ScannedHostKey>;
  exec(target: Target, req: ExecRequest): Promise<ExecResult>;
  /** Streams a remote file out (used by transfers). */
  readFile(
    target: Target,
    path: string,
    opts?: { sudo?: boolean; offset?: number },
  ): Promise<Readable>;
  /** Streams data into a remote file (append when offset > 0). */
  writeFile(
    target: Target,
    path: string,
    data: Readable,
    opts?: { sudo?: boolean; mode?: string; append?: boolean },
  ): Promise<void>;
}

export class HostKeyMismatchError extends Error {
  constructor(expected: string, actual: string) {
    super(
      `Host key mismatch: expected ${expected}, the server presented ${actual}. Tulia refused to connect.`,
    );
  }
}

/** POSIX single-quote escaping: the only way arguments reach the remote shell. */
export function shellQuote(arg: string): string {
  if (arg.includes('\0')) throw new Error('Arguments cannot contain NUL bytes');
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function buildCommand(args: string[], sudo: boolean): string {
  const base = `bash -s -- ${args.map(shellQuote).join(' ')}`.trimEnd();
  return sudo ? `sudo -n ${base}` : base;
}

export class SshExecutor implements RemoteExecutor {
  readonly kind = 'ssh' as const;

  constructor(private readonly opts: { readyTimeoutMs?: number } = {}) {}

  scanHostKey(host: string, port: number): Promise<ScannedHostKey> {
    return new Promise((resolve, reject) => {
      const conn = new ssh2.Client();
      let captured: ScannedHostKey | undefined;
      const done = (err?: Error) => {
        conn.end();
        if (captured) resolve(captured);
        else reject(err ?? new Error('The server did not present a host key.'));
      };
      conn.on('error', (err) => done(err));
      conn.on('close', () => done());
      conn.connect({
        host,
        port,
        username: 'tulia-host-key-scan',
        readyTimeout: this.opts.readyTimeoutMs ?? 15_000,
        algorithms: {
          serverHostKey: ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-512', 'rsa-sha2-256'],
        },
        hostVerifier: (key: Buffer) => {
          const keyType = key.subarray(4, 4 + key.readUInt32BE(0)).toString();
          captured = {
            keyType,
            publicKey: `${keyType} ${key.toString('base64')}`,
            fingerprint: fingerprintOfBlob(key),
          };
          return false; // abort the handshake: we only wanted the key
        },
      });
    });
  }

  private connect(target: Target): Promise<ssh2.Client> {
    if (!target.hostKeyFingerprint) {
      return Promise.reject(
        new Error("This server's identity (host key) is not confirmed. Tulia refuses to connect."),
      );
    }
    return new Promise((resolve, reject) => {
      const conn = new ssh2.Client();
      let presented = '';
      conn.on('ready', () => resolve(conn));
      conn.on('error', (err) =>
        reject(
          presented && presented !== target.hostKeyFingerprint
            ? new HostKeyMismatchError(target.hostKeyFingerprint, presented)
            : err,
        ),
      );
      conn.connect({
        host: target.host,
        port: target.port,
        username: target.username,
        privateKey: target.privateKey,
        readyTimeout: this.opts.readyTimeoutMs ?? 20_000,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
        hostVerifier: (key: Buffer) => {
          presented = fingerprintOfBlob(key);
          return presented === target.hostKeyFingerprint;
        },
      });
    });
  }

  async exec(target: Target, req: ExecRequest): Promise<ExecResult> {
    const conn = await this.connect(target);
    try {
      return await new Promise<ExecResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          conn.end();
          reject(new Error(`Timed out after ${Math.round(req.timeoutMs / 1000)} s`));
        }, req.timeoutMs);
        const abort = () => {
          clearTimeout(timer);
          conn.end();
          reject(new Error('Cancelled'));
        };
        req.signal?.addEventListener('abort', abort, { once: true });
        conn.exec(buildCommand(req.args, req.sudo), (err, stream) => {
          if (err) {
            clearTimeout(timer);
            reject(err);
            return;
          }
          let stdout = '';
          let stderr = '';
          stream.on('data', (d: Buffer) => {
            const s = d.toString('utf8');
            stdout += s;
            req.onOutput?.(s, 'stdout');
          });
          stream.stderr.on('data', (d: Buffer) => {
            const s = d.toString('utf8');
            stderr += s;
            req.onOutput?.(s, 'stderr');
          });
          stream.on('close', (code: number | null) => {
            clearTimeout(timer);
            req.signal?.removeEventListener('abort', abort);
            resolve({ code: code ?? 255, stdout, stderr });
          });
          stream.end(withPayload(req.script, req.stdin));
        });
      });
    } finally {
      conn.end();
    }
  }

  async readFile(
    target: Target,
    path: string,
    opts: { sudo?: boolean; offset?: number } = {},
  ): Promise<Readable> {
    const conn = await this.connect(target);
    return new Promise((resolve, reject) => {
      const cmd = `${opts.sudo ? 'sudo -n ' : ''}tail -c +${(opts.offset ?? 0) + 1} -- ${shellQuote(path)}`;
      conn.exec(cmd, (err, stream) => {
        if (err) {
          conn.end();
          reject(err);
          return;
        }
        // Hand back a plain stream; stderr must be consumed or the channel never closes.
        // Piped, so a slow reader slows the server down instead of filling this process's memory.
        const out = new PassThrough();
        let ended = false;
        let exit: { code: number | null } | undefined;
        const finish = () => {
          if (!ended || !exit || out.destroyed) return;
          // No exit code means the connection dropped or the command was killed: the data is cut short.
          if (exit.code === 0) out.end();
          else
            out.destroy(
              new Error(
                `Reading ${path} failed (${exit.code ?? 'connection closed'}): ${stderr.trim()}`,
              ),
            );
        };
        let stderr = '';
        stream.stderr.on('data', (d: Buffer) => {
          stderr += d.toString();
        });
        stream.on('end', () => {
          ended = true;
          finish();
        });
        stream.on('close', (code: number | null | undefined) => {
          exit = { code: code ?? null };
          conn.end();
          finish();
        });
        // The reader left early (cancelled download): closing the connection stops the remote command.
        out.on('close', () => conn.destroy());
        stream.pipe(out, { end: false });
        resolve(out);
      });
    });
  }

  async writeFile(
    target: Target,
    path: string,
    data: Readable,
    opts: { sudo?: boolean; mode?: string; append?: boolean } = {},
  ): Promise<void> {
    const conn = await this.connect(target);
    try {
      await new Promise<void>((resolve, reject) => {
        const umask = opts.mode ? `umask 077 && ` : '';
        const redirect = opts.append ? '>>' : '>';
        const chmod = opts.mode ? ` && chmod ${shellQuote(opts.mode)} -- ${shellQuote(path)}` : '';
        const inner = `${umask}cat ${redirect} ${shellQuote(path)}${chmod}`;
        const cmd = opts.sudo ? `sudo -n sh -c ${shellQuote(inner)}` : `sh -c ${shellQuote(inner)}`;
        conn.exec(cmd, (err, stream) => {
          if (err) {
            reject(err);
            return;
          }
          let stderr = '';
          // Both output streams must be consumed or the channel never emits close.
          stream.on('data', () => {});
          stream.stderr.on('data', (d: Buffer) => {
            stderr += d.toString();
          });
          let failed: Error | null = null;
          stream.on('close', (code: number | null) => {
            if (failed) reject(failed);
            else if (code === 0) resolve();
            else
              reject(
                new Error(
                  `Writing ${path} failed (${code ?? 'connection closed'}): ${stderr.trim()}`,
                ),
              );
          });
          // If the stream from the old server fails (cancel, network), stop the remote write instead of waiting forever.
          data.on('error', (err) => {
            failed = err;
            stream.end();
            conn.end();
          });
          data.pipe(stream as unknown as Writable);
        });
      });
    } finally {
      conn.end();
    }
  }
}

/**
 * The script travels on stdin to `bash -s`, so an optional payload (a rendered template, a secret
 * moved in memory) is prepended as a base64 variable that lib.sh's `payload` function decodes.
 */
export function withPayload(script: string, payload: string | Buffer | undefined): string {
  if (payload === undefined) return script;
  const b64 = (typeof payload === 'string' ? Buffer.from(payload) : payload).toString('base64');
  return `TULIA_PAYLOAD_B64='${b64}'\n${script}`;
}

export function bufferStream(data: string | Buffer): Readable {
  return Readable.from([typeof data === 'string' ? Buffer.from(data) : data]);
}
