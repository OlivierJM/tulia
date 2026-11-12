import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sodium from 'libsodium-wrappers';
import { describe, expect, it } from 'vitest';
import { loadOrCreateInstanceKeys, Vault } from './crypto';

describe('Vault (envelope encryption)', () => {
  it('round-trips and never stores the plaintext', async () => {
    await sodium.ready;
    const vault = await Vault.create(sodium.crypto_secretbox_keygen());
    const secret = 'APP_KEY=base64:supersecretvalue==';
    const blob = await vault.encrypt(secret);
    expect(blob).not.toContain('supersecret');
    expect(JSON.parse(blob)).toMatchObject({ v: 1 });
    expect(await vault.decrypt(blob)).toBe(secret);
  });

  it('uses a fresh data key per value', async () => {
    await sodium.ready;
    const vault = await Vault.create(sodium.crypto_secretbox_keygen());
    const a = JSON.parse(await vault.encrypt('same'));
    const b = JSON.parse(await vault.encrypt('same'));
    expect(a.dk).not.toBe(b.dk);
    expect(a.ct).not.toBe(b.ct);
  });

  it('fails to decrypt with a different master key', async () => {
    await sodium.ready;
    const blob = await (await Vault.create(sodium.crypto_secretbox_keygen())).encrypt('x');
    const other = await Vault.create(sodium.crypto_secretbox_keygen());
    await expect(other.decrypt(blob)).rejects.toThrow();
  });
});

describe('loadOrCreateInstanceKeys', () => {
  it('generates keys on first boot with mode 600 and reuses them later', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'keelson-keys-')), 'data');
    const first = await loadOrCreateInstanceKeys(dir);
    expect(first.created).toBe(true);
    expect(statSync(join(dir, 'master.key')).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'session.secret')).mode & 0o777).toBe(0o600);
    const second = await loadOrCreateInstanceKeys(dir);
    expect(second.created).toBe(false);
    expect(Buffer.from(second.masterKey).equals(Buffer.from(first.masterKey))).toBe(true);
  });
});
