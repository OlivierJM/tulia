/** Policy files (policies/*.yaml) are data: read at runtime, so they change without a release. */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function policiesDir(): string {
  const candidates = [
    process.env.KEELSON_POLICIES_DIR,
    resolve(import.meta.dirname, 'policies'),
    resolve(import.meta.dirname, '../../../policies'),
    resolve(process.cwd(), 'policies'),
  ].filter((p): p is string => Boolean(p));
  for (const dir of candidates) if (existsSync(join(dir, 'drift-rules.yaml'))) return dir;
  throw new Error(`Policy files not found (looked in ${candidates.join(', ')})`);
}

export function readPolicy(name: string): string {
  return readFileSync(join(policiesDir(), name), 'utf8');
}
