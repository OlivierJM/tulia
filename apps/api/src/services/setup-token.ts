/**
 * First-run setup token (Part C.1). Generated on boot while no user exists, kept in the data
 * directory (mode 600) as a SHA-256 hash, printed once to the logs as a setup URL.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomToken } from '@keelson/db/crypto';

const file = (dataDir: string) => join(dataDir, 'setup-token.sha256');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Creates a new token (replacing any previous one) and returns it in plain text, once. */
export async function issueSetupToken(dataDir: string, preset?: string): Promise<string> {
  // KEELSON_SETUP_TOKEN lets automated installs (and the E2E suite) know the token in advance.
  const token = preset && preset.length >= 16 ? preset : await randomToken(24);
  writeFileSync(file(dataDir), `${sha256(token)}\n`, { mode: 0o600 });
  chmodSync(file(dataDir), 0o600);
  return token;
}

export function checkSetupToken(dataDir: string, token: string): boolean {
  if (!existsSync(file(dataDir))) return false;
  const expected = Buffer.from(readFileSync(file(dataDir), 'utf8').trim(), 'hex');
  const actual = Buffer.from(sha256(token), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function consumeSetupToken(dataDir: string): void {
  rmSync(file(dataDir), { force: true });
}
