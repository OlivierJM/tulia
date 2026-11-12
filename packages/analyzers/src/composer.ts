/**
 * Composer version constraints (Part F 3.1): parses the subset Composer uses for `php` and
 * packages — `^`, `~`, comparison operators, wildcards, hyphen ranges, AND (space or comma) and OR
 * (`||` or `|`) — and answers whether a PHP version or branch satisfies it.
 */
export type Version = [number, number, number];

export function parseVersion(v: string): Version | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

export function compare(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

interface Bound {
  v: Version;
  inclusive: boolean;
}
interface Range {
  min?: Bound;
  max?: Bound;
}

const parts = (v: string) =>
  v
    .replace(/^v/, '')
    .split('.')
    .filter((p) => p !== '');

function caret(v: string): Range {
  const p = parts(v).map(Number);
  const base = parseVersion(v)!;
  if ((p[0] ?? 0) > 0 || p.length === 1)
    return { min: { v: base, inclusive: true }, max: { v: [base[0] + 1, 0, 0], inclusive: false } };
  if ((p[1] ?? 0) > 0 || p.length === 2)
    return { min: { v: base, inclusive: true }, max: { v: [0, base[1] + 1, 0], inclusive: false } };
  return { min: { v: base, inclusive: true }, max: { v: [0, 0, base[2] + 1], inclusive: false } };
}

function tilde(v: string): Range {
  const p = parts(v);
  const base = parseVersion(v)!;
  // ~8.1 means >=8.1 <9.0; ~8.1.0 means >=8.1.0 <8.2.0
  if (p.length <= 2)
    return { min: { v: base, inclusive: true }, max: { v: [base[0] + 1, 0, 0], inclusive: false } };
  return {
    min: { v: base, inclusive: true },
    max: { v: [base[0], base[1] + 1, 0], inclusive: false },
  };
}

function wildcard(v: string): Range {
  const p = parts(v.replace(/\.[*x]$/i, ''));
  if (v === '*' || p.length === 0) return {};
  const base = parseVersion(p.join('.'))!;
  if (p.length === 1)
    return { min: { v: base, inclusive: true }, max: { v: [base[0] + 1, 0, 0], inclusive: false } };
  return {
    min: { v: base, inclusive: true },
    max: { v: [base[0], base[1] + 1, 0], inclusive: false },
  };
}

function single(term: string): Range {
  const t = term.trim().replace(/@\w+$/, '');
  if (t === '' || t === '*') return {};
  if (t.startsWith('^')) return caret(t.slice(1));
  if (t.startsWith('~')) return tilde(t.slice(1));
  if (/[*x]$/i.test(t) && /^[\d.]+\.[*x]$|^[*x]$/i.test(t)) return wildcard(t);
  const m = /^(>=|<=|>|<|!=|==|=)?\s*(.+)$/.exec(t);
  const op = m?.[1] ?? '=';
  const raw = m?.[2] ?? t;
  const v = parseVersion(raw);
  if (!v) throw new Error(`Cannot parse constraint "${term}"`);
  switch (op) {
    case '>=':
      return { min: { v, inclusive: true } };
    case '>':
      return { min: { v, inclusive: false } };
    case '<=':
      return { max: { v, inclusive: true } };
    case '<':
      return { max: { v, inclusive: false } };
    case '!=':
      return {}; // treated as permissive; exclusions of single versions are irrelevant for branch checks
    default: {
      // Exact versions with fewer parts behave like wildcards (8.1 == 8.1.*).
      const n = parts(raw).length;
      if (n < 3) return wildcard(`${raw}.*`);
      return { min: { v, inclusive: true }, max: { v, inclusive: true } };
    }
  }
}

/** A constraint is an OR of AND-groups of ranges. */
export interface Constraint {
  raw: string;
  any: Range[][];
}

export function parseConstraint(raw: string): Constraint {
  const any = raw
    .split(/\s*\|\|?\s*/)
    .filter((g) => g.trim() !== '')
    .map((group) => {
      const hyphen = /^\s*(\S+)\s+-\s+(\S+)\s*$/.exec(group);
      if (hyphen) {
        const hi = parts(hyphen[2]!);
        const upper: Range =
          hi.length < 3
            ? {
                max: {
                  v:
                    hi.length === 1
                      ? [Number(hi[0]) + 1, 0, 0]
                      : [Number(hi[0]), Number(hi[1]) + 1, 0],
                  inclusive: false,
                },
              }
            : { max: { v: parseVersion(hyphen[2]!)!, inclusive: true } };
        return [{ min: { v: parseVersion(hyphen[1]!)!, inclusive: true } }, upper];
      }
      return group
        .replace(/(>=|<=|>|<|!=|==|=)\s+/g, '$1')
        .split(/[\s,]+/)
        .filter((t) => t.trim() !== '')
        .map(single);
    });
  return { raw, any };
}

function inRange(v: Version, r: Range): boolean {
  if (r.min) {
    const c = compare(v, r.min.v);
    if (c < 0 || (c === 0 && !r.min.inclusive)) return false;
  }
  if (r.max) {
    const c = compare(v, r.max.v);
    if (c > 0 || (c === 0 && !r.max.inclusive)) return false;
  }
  return true;
}

export function satisfies(version: string, constraint: string | Constraint): boolean {
  const v = parseVersion(version);
  if (!v) return false;
  const c = typeof constraint === 'string' ? parseConstraint(constraint) : constraint;
  return c.any.some((group) => group.every((r) => inRange(v, r)));
}

/** True when some patch release of a `major.minor` branch satisfies the constraint. */
export function allowsBranch(branch: string, constraint: string | Constraint): boolean {
  const [maj, min] = branch.split('.').map(Number) as [number, number];
  // Probe the start and a high patch of the branch: constraints are monotonic ranges per group.
  return satisfies(`${maj}.${min}.0`, constraint) || satisfies(`${maj}.${min}.999`, constraint);
}

export interface ComposerFacts {
  /** composer.json require (package → constraint). */
  require: Record<string, string>;
  /** composer.json config.platform.php. */
  platformPhp: string | null;
  /** Installed packages from composer.lock (name → version). */
  packages: Record<string, string>;
  /** PHP constraints of installed packages (from composer.lock). */
  phpRequirements: { package: string; constraint: string }[];
  /** ext-* requirements → packages that need them. */
  extRequirements: Record<string, string[]>;
}

/** Parses composer.json + composer.lock text (for uploads and the kit generator). */
export function readComposerFiles(composerJson: string, composerLock?: string): ComposerFacts {
  const json = JSON.parse(composerJson) as {
    require?: Record<string, string>;
    config?: { platform?: { php?: string } };
  };
  const facts: ComposerFacts = {
    require: json.require ?? {},
    platformPhp: json.config?.platform?.php ?? null,
    packages: {},
    phpRequirements: [],
    extRequirements: {},
  };
  if (composerLock) {
    const lock = JSON.parse(composerLock) as {
      packages?: { name: string; version: string; require?: Record<string, string> }[];
    };
    for (const p of lock.packages ?? []) {
      facts.packages[p.name] = p.version;
      for (const [k, v] of Object.entries(p.require ?? {})) {
        if (k === 'php') facts.phpRequirements.push({ package: p.name, constraint: v });
        else if (k.startsWith('ext-')) {
          facts.extRequirements[k] = [...(facts.extRequirements[k] ?? []), p.name];
        }
      }
    }
  }
  return facts;
}

export interface PhpBranchVerdict {
  branch: string;
  allowed: boolean;
  /** Packages (and the root requirement) that exclude this branch. */
  blockers: { package: string; constraint: string }[];
}

/**
 * Which PHP branches the app's dependencies allow. The root `require.php` and every installed
 * package's `php` constraint must allow the branch. `config.platform.php` is reported separately:
 * it pins resolution and must be raised when the target branch differs.
 */
export function phpBranchVerdicts(facts: ComposerFacts, branches: string[]): PhpBranchVerdict[] {
  const reqs = [
    ...(facts.require.php
      ? [{ package: '(composer.json require.php)', constraint: facts.require.php }]
      : []),
    ...facts.phpRequirements,
  ];
  return branches.map((branch) => {
    const blockers = reqs.filter((r) => {
      try {
        return !allowsBranch(branch, r.constraint);
      } catch {
        return true;
      }
    });
    return { branch, allowed: blockers.length === 0, blockers };
  });
}
