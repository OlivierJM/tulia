/**
 * Envelope encryption for secrets at rest (Part E.1): each value is sealed with a fresh random data
 * key (libsodium secretbox, XSalsa20-Poly1305), and the data key is sealed with the master key.
 * The stored blob is JSON: { v, kid, dk, ct } with base64 nonce||ciphertext fields.
 *
 * The backend is pluggable (`KeyBackend`) so the master key can later move to AWS Secrets Manager/KMS.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sodium from 'libsodium-wrappers';

const B64 = () => sodium.base64_variants.ORIGINAL;

export interface KeyBackend {
  /** Identifier recorded in each blob so keys can be rotated. */
  readonly keyId: string;
  wrap(dataKey: Uint8Array): Promise<string>;
  unwrap(wrapped: string): Promise<Uint8Array>;
}

export class LocalKeyBackend implements KeyBackend {
  readonly keyId: string;
  constructor(private readonly masterKey: Uint8Array) {
    if (masterKey.length !== 32) throw new Error('master key must be 32 bytes');
    this.keyId = `local:${Buffer.from(sodium.crypto_generichash(16, masterKey, null)).toString('hex')}`;
  }
  async wrap(dataKey: Uint8Array): Promise<string> {
    return seal(dataKey, this.masterKey);
  }
  async unwrap(wrapped: string): Promise<Uint8Array> {
    return open(wrapped, this.masterKey);
  }
}

function seal(plain: Uint8Array, key: Uint8Array): string {
  const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES);
  const ct = sodium.crypto_secretbox_easy(plain, nonce, key);
  const out = new Uint8Array(nonce.length + ct.length);
  out.set(nonce);
  out.set(ct, nonce.length);
  return sodium.to_base64(out, B64());
}

function open(blob: string, key: Uint8Array): Uint8Array {
  const raw = sodium.from_base64(blob, B64());
  const nonce = raw.slice(0, sodium.crypto_secretbox_NONCEBYTES);
  const ct = raw.slice(sodium.crypto_secretbox_NONCEBYTES);
  return sodium.crypto_secretbox_open_easy(ct, nonce, key);
}

export class Vault {
  private constructor(private readonly backend: KeyBackend) {}

  static async create(backend: KeyBackend | Uint8Array): Promise<Vault> {
    await sodium.ready;
    return new Vault(backend instanceof Uint8Array ? new LocalKeyBackend(backend) : backend);
  }

  async encrypt(plaintext: string): Promise<string> {
    const dataKey = sodium.crypto_secretbox_keygen();
    try {
      const ct = seal(sodium.from_string(plaintext), dataKey);
      const dk = await this.backend.wrap(dataKey);
      return JSON.stringify({ v: 1, kid: this.backend.keyId, dk, ct });
    } finally {
      sodium.memzero(dataKey);
    }
  }

  async decrypt(blob: string): Promise<string> {
    const parsed = JSON.parse(blob) as { v: number; kid: string; dk: string; ct: string };
    if (parsed.v !== 1) throw new Error(`unsupported secret blob version ${parsed.v}`);
    const dataKey = await this.backend.unwrap(parsed.dk);
    try {
      return sodium.to_string(open(parsed.ct, dataKey));
    } finally {
      sodium.memzero(dataKey);
    }
  }
}

export async function randomToken(bytes = 32): Promise<string> {
  await sodium.ready;
  return sodium.to_base64(sodium.randombytes_buf(bytes), sodium.base64_variants.URLSAFE_NO_PADDING);
}

export interface InstanceKeys {
  masterKey: Uint8Array;
  sessionSecret: string;
  /** True when the keys were generated during this call (first boot). */
  created: boolean;
}

/**
 * Loads the master key and session secret from env or the data directory, generating them on first
 * boot (files mode 600 in a directory mode 700). `KEELSON_MASTER_KEY` (base64, 32 bytes) wins.
 */
export async function loadOrCreateInstanceKeys(
  dataDir: string,
  envMasterKey?: string,
): Promise<InstanceKeys> {
  await sodium.ready;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const keyFile = join(dataDir, 'master.key');
  const sessionFile = join(dataDir, 'session.secret');
  let created = false;

  let masterKey: Uint8Array;
  if (envMasterKey) {
    masterKey = sodium.from_base64(envMasterKey.trim(), sodium.base64_variants.ORIGINAL);
  } else if (existsSync(keyFile)) {
    masterKey = sodium.from_base64(
      readFileSync(keyFile, 'utf8').trim(),
      sodium.base64_variants.ORIGINAL,
    );
  } else {
    masterKey = sodium.crypto_secretbox_keygen();
    writeFileSync(keyFile, `${sodium.to_base64(masterKey, sodium.base64_variants.ORIGINAL)}\n`, {
      mode: 0o600,
    });
    chmodSync(keyFile, 0o600);
    created = true;
  }
  if (masterKey.length !== 32) throw new Error('KEELSON_MASTER_KEY must decode to 32 bytes');

  let sessionSecret: string;
  if (existsSync(sessionFile)) {
    sessionSecret = readFileSync(sessionFile, 'utf8').trim();
  } else {
    sessionSecret = await randomToken(48);
    writeFileSync(sessionFile, `${sessionSecret}\n`, { mode: 0o600 });
    chmodSync(sessionFile, 0o600);
    created = true;
  }
  return { masterKey, sessionSecret, created };
}
