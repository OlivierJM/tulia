import { describe, expect, it } from 'vitest';
import { generateEd25519, inspectPrivateKey, inspectPublicKeyLine } from './keys';

describe('ssh key helpers', () => {
  it('derives the public key and a SHA256 fingerprint from a private key', () => {
    const pair = generateEd25519('test');
    const info = inspectPrivateKey(pair.privateKey);
    expect(info.keyType).toBe('ssh-ed25519');
    expect(info.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(inspectPublicKeyLine(pair.publicKey).fingerprint).toBe(info.fingerprint);
  });

  it('rejects garbage and public keys', () => {
    expect(() => inspectPrivateKey('not a key')).toThrow();
    const pair = generateEd25519();
    expect(() => inspectPrivateKey(pair.publicKey)).toThrow(/public key/);
  });

  it('only returns keys that ssh2 can parse (its generator is occasionally malformed)', () => {
    for (let i = 0; i < 1500; i++) {
      const k = generateEd25519('tulia-test');
      expect(() => inspectPrivateKey(k.privateKey)).not.toThrow();
    }
  });
});
