import { createHash } from 'node:crypto';
import ssh2 from 'ssh2';

export interface SshKeyInfo {
  keyType: string;
  /** OpenSSH public key line, e.g. `ssh-ed25519 AAAA… keelson`. */
  publicKey: string;
  /** `SHA256:…` fingerprint, the same format as `ssh-keygen -lf`. */
  fingerprint: string;
}

export function fingerprintOfBlob(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}

/** Parses an OpenSSH private key (unencrypted) and derives its public key and fingerprint. */
export function inspectPrivateKey(privateKey: string, comment = 'keelson'): SshKeyInfo {
  const parsed = ssh2.utils.parseKey(privateKey);
  if (parsed instanceof Error) throw new Error(`Not a valid private key: ${parsed.message}`);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!key) throw new Error('Not a valid private key.');
  if (!key.isPrivateKey()) throw new Error('This is a public key. Paste the private key.');
  const blob = key.getPublicSSH();
  return {
    keyType: key.type,
    publicKey: `${key.type} ${blob.toString('base64')} ${comment}`,
    fingerprint: fingerprintOfBlob(blob),
  };
}

/** Parses a host public key line (`ssh-ed25519 AAAA…`) into type, blob and fingerprint. */
export function inspectPublicKeyLine(line: string): {
  keyType: string;
  blob: Buffer;
  fingerprint: string;
} {
  const [keyType, b64] = line.trim().split(/\s+/);
  if (!keyType || !b64) throw new Error('Not an OpenSSH public key line.');
  const blob = Buffer.from(b64, 'base64');
  return { keyType, blob, fingerprint: fingerprintOfBlob(blob) };
}

/** Generates a new ed25519 key pair (for the deploy user, test fixtures). */
export function generateEd25519(comment = 'keelson'): { privateKey: string; publicKey: string } {
  const pair = ssh2.utils.generateKeyPairSync('ed25519', { comment });
  return { privateKey: pair.private, publicKey: pair.public };
}
