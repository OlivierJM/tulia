/**
 * Operation scripts live in packages/ops/scripts/*.sh. They are read from disk at runtime (copied
 * next to the bundle in the image) and identified by SHA-256, which every run step records.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const cache = new Map<string, { content: string; sha256: string }>();

export function scriptsDir(): string {
  const candidates = [
    process.env.KEELSON_SCRIPTS_DIR,
    resolve(import.meta.dirname, 'scripts'),
    resolve(import.meta.dirname, '../scripts'),
  ].filter((p): p is string => Boolean(p));
  for (const dir of candidates) if (existsSync(join(dir, 'lib.sh'))) return dir;
  throw new Error(`Operation scripts not found (looked in ${candidates.join(', ')})`);
}

export function loadScript(name: string): { content: string; sha256: string } {
  let s = cache.get(name);
  if (!s) {
    const dir = scriptsDir();
    const lib = readFileSync(join(dir, 'lib.sh'), 'utf8');
    // `# keelson:include other.sh` lines are replaced by that file (one level, no recursion).
    const body = readFileSync(join(dir, name), 'utf8').replace(
      /^# keelson:include ([\w.-]+\.sh)$/gm,
      (_m, inc: string) => readFileSync(join(dir, inc), 'utf8'),
    );
    // Scripts are self-contained when sent: the shared library is prepended.
    const content = `${lib}\n# ---- ${name}\n${body}`;
    s = { content, sha256: createHash('sha256').update(content).digest('hex') };
    cache.set(name, s);
  }
  return s;
}

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Stable hash of an input object (keys sorted), recorded in audit events instead of the input. */
export function inputHash(input: unknown): string {
  return sha256(stableStringify(input));
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`;
}
