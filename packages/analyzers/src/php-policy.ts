/**
 * PHP security policy (Part E.6), enforced in code with the rules as data (policies/php.yaml).
 * Fails closed: a version that cannot be compared is treated as below the floor, and a Laravel
 * version missing from the frameworks table counts as not supporting the PHP branch.
 */
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { type ComposerFacts, compare, parseVersion, phpBranchVerdicts } from './composer';

const dateish = z
  .union([z.string(), z.date()])
  .transform((d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d));

export const phpPolicySchema = z.object({
  version: z.literal(1),
  updated: dateish,
  allowedBranches: z.array(
    z.object({ branch: z.string(), floor: z.string(), securitySupportUntil: dateish }),
  ),
  endOfLife: z.array(z.object({ branch: z.string(), on: dateish })),
  advisories: z
    .array(z.object({ id: z.string(), cvss: z.number(), fixedIn: z.array(z.string()) }))
    .default([]),
  upcoming: z.string().optional(),
  rules: z.object({
    rejectDotZero: z.boolean().default(true),
    rejectPrereleases: z.boolean().default(true),
    packageSource: z.string(),
    sapi: z.string(),
    unknownVersionIs: z.literal('below_floor'),
  }),
  frameworks: z.record(z.string(), z.record(z.string(), z.array(z.string()))).default({}),
});
export type PhpPolicy = z.infer<typeof phpPolicySchema>;

export function loadPhpPolicy(yamlText: string): PhpPolicy {
  return phpPolicySchema.parse(parseYaml(yamlText));
}

export type PolicyStatus =
  | 'compliant'
  | 'below_floor'
  | 'branch_not_allowed'
  | 'end_of_life'
  | 'prerelease'
  | 'framework_unsupported'
  | 'unknown';

export interface PolicyVerdict {
  version: string | null;
  branch: string | null;
  compliant: boolean;
  status: PolicyStatus;
  floor: string | null;
  reason: string;
  advisories: string[];
}

export interface AppFacts {
  /** From discovery (`php artisan --version`); null skips the Laravel check. */
  laravelVersion?: string | null;
}

export function evaluatePhpVersion(
  version: string | null | undefined,
  policy: PhpPolicy,
  app: AppFacts = {},
): PolicyVerdict {
  const fail = (
    status: PolicyStatus,
    branch: string | null,
    floor: string | null,
    reason: string,
    advisories: string[] = [],
  ): PolicyVerdict => ({
    version: version ?? null,
    branch,
    compliant: false,
    status,
    floor,
    reason,
    advisories,
  });
  if (!version)
    return fail(
      'unknown',
      null,
      null,
      'The PHP version is unknown, so it is treated as below the security floor. Run discovery.',
    );
  if (policy.rules.rejectPrereleases && /(alpha|beta|rc|dev)/i.test(version)) {
    return fail(
      'prerelease',
      null,
      null,
      `PHP ${version} is a pre-release. Only stable releases are allowed.`,
    );
  }
  const v = parseVersion(version);
  if (!v || !/^\d+\.\d+\.\d+/.test(version))
    return fail(
      'unknown',
      null,
      null,
      `"${version}" cannot be compared with the policy, so it is treated as below the floor.`,
    );
  const branch = `${v[0]}.${v[1]}`;
  const advisories = policy.advisories
    .filter((a) => {
      const fixes = a.fixedIn.map(parseVersion).filter((f) => f !== null);
      const fix = fixes.find((f) => f[0] === v[0] && f[1] === v[1]);
      if (fix) return compare(v, fix) < 0;
      // No fix listed for this branch: a branch newer than every fixed branch was released
      // after the fix and includes it; an older one (end of life) never got it.
      return fixes.some((f) => compare([v[0], v[1], 0], [f[0], f[1], 0]) < 0);
    })
    .map((a) => a.id);
  const eol = policy.endOfLife.find((e) => e.branch === branch);
  const allowed = policy.allowedBranches.find((b) => b.branch === branch);
  if (!allowed) {
    if (eol) {
      return fail(
        'end_of_life',
        branch,
        null,
        `PHP ${branch} is not allowed: it ${new Date(eol.on) < new Date(policy.updated) ? 'reached' : 'reaches'} end of life on ${eol.on}. Move to PHP ${policy.allowedBranches.map((b) => b.branch).join(', ')}.`,
        advisories,
      );
    }
    return fail(
      'branch_not_allowed',
      branch,
      null,
      `PHP ${branch} is not an allowed branch (${policy.allowedBranches.map((b) => b.branch).join(', ')}).`,
      advisories,
    );
  }
  if (policy.rules.rejectDotZero && v[2] === 0) {
    return fail(
      'below_floor',
      branch,
      allowed.floor,
      `PHP ${version} is a .0 release. Use ${allowed.floor} or later.`,
      advisories,
    );
  }
  const floor = parseVersion(allowed.floor)!;
  if (compare(v, floor) < 0) {
    const cves = advisories.length ? ` It is affected by ${advisories.join(' and ')}.` : '';
    return fail(
      'below_floor',
      branch,
      allowed.floor,
      `PHP ${version} is below the security floor ${allowed.floor}.${cves} Update php${branch} from ${policy.rules.packageSource} and restart PHP-FPM.`,
      advisories,
    );
  }
  const laravel = app.laravelVersion ? parseVersion(app.laravelVersion) : null;
  if (laravel) {
    const supported = policy.frameworks['laravel/framework']?.[String(laravel[0])];
    if (!supported) {
      return fail(
        'framework_unsupported',
        branch,
        allowed.floor,
        `Laravel ${laravel[0]} is not in the framework table in policies/php.yaml, so PHP ${branch} cannot be confirmed as supported. Add it there.`,
      );
    }
    if (!supported.includes(branch)) {
      return fail(
        'framework_unsupported',
        branch,
        allowed.floor,
        `PHP ${branch} is not supported by Laravel ${laravel[0]} (it supports PHP ${supported.join(', ')}). Use a supported branch or upgrade Laravel.`,
      );
    }
  }
  return {
    version,
    branch,
    compliant: true,
    status: 'compliant',
    floor: allowed.floor,
    reason: laravel
      ? `PHP ${version} meets the ${allowed.floor} floor for ${branch} and is supported by Laravel ${laravel[0]}.`
      : `PHP ${version} meets the ${allowed.floor} floor for ${branch}.`,
    advisories: [],
  };
}

export interface TargetChoice {
  branch: string | null;
  reasons: string[];
  rejected: { branch: string; why: string }[];
}

/**
 * Chooses the newest allowed PHP branch that the app's dependencies and framework support.
 * Sekela: Laravel 10 supports up to 8.3 and lcobucci/jwt 5.3.0 caps at 8.3 → target 8.3.
 */
export function chooseTargetPhp(facts: ComposerFacts, policy: PhpPolicy): TargetChoice {
  const branches = policy.allowedBranches.map((b) => b.branch);
  const verdicts = phpBranchVerdicts(facts, branches);
  const rejected: TargetChoice['rejected'] = [];
  const supported: string[] = [];
  for (const v of verdicts) {
    const why: string[] = v.blockers.map((b) => `${b.package} requires ${b.constraint}`);
    for (const [pkg, table] of Object.entries(policy.frameworks)) {
      const installed = facts.packages[pkg];
      if (!installed) continue;
      const major = String(parseVersion(installed)?.[0] ?? '');
      const ok = table[major];
      if (ok && !ok.includes(v.branch))
        why.push(`${pkg} ${major} supports PHP ${ok[0]} to ${ok[ok.length - 1]}`);
    }
    if (why.length) rejected.push({ branch: v.branch, why: why.join('; ') });
    else supported.push(v.branch);
  }
  const branch = supported.sort((a, b) => compare(parseVersion(b)!, parseVersion(a)!))[0] ?? null;
  const reasons: string[] = [];
  if (branch) {
    reasons.push(`PHP ${branch} is the newest allowed branch every installed package supports.`);
    for (const r of rejected) reasons.push(`Not ${r.branch}: ${r.why}.`);
    if (facts.platformPhp && !facts.platformPhp.startsWith(branch)) {
      reasons.push(
        `composer.json config.platform.php is ${facts.platformPhp}; the kit raises it to ${branch} when the target is ready.`,
      );
    }
  } else {
    reasons.push(
      'No allowed PHP branch satisfies every installed package. Upgrade the blocking packages first.',
    );
    for (const r of rejected) reasons.push(`Not ${r.branch}: ${r.why}.`);
  }
  return { branch, reasons, rejected };
}

/** Composer ext-* names that a PHP package from the profile provides (others are in php-common). */
const EXT_PACKAGES: Record<string, string> = {
  'ext-pdo_mysql': 'mysql',
  'ext-mysqli': 'mysql',
  'ext-mysqlnd': 'mysql',
  'ext-mbstring': 'mbstring',
  'ext-dom': 'xml',
  'ext-xml': 'xml',
  'ext-simplexml': 'xml',
  'ext-xmlwriter': 'xml',
  'ext-xmlreader': 'xml',
  'ext-curl': 'curl',
  'ext-gd': 'gd',
  'ext-zip': 'zip',
  'ext-bcmath': 'bcmath',
  'ext-intl': 'intl',
  'ext-gmp': 'gmp',
  'ext-soap': 'soap',
  'ext-pdo_sqlite': 'sqlite3',
  'ext-sqlite3': 'sqlite3',
  'ext-redis': 'redis',
  'ext-imagick': 'imagick',
};

export function missingExtensions(
  facts: ComposerFacts,
  profileExtensions: string[],
): { ext: string; package: string; neededBy: string[] }[] {
  const out: { ext: string; package: string; neededBy: string[] }[] = [];
  for (const [ext, who] of Object.entries(facts.extRequirements)) {
    const pkg = EXT_PACKAGES[ext];
    if (pkg && !profileExtensions.includes(pkg)) out.push({ ext, package: pkg, neededBy: who });
  }
  return out;
}
