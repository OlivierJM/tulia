/**
 * Drift scanner (Part E.5): evaluates policies/drift-rules.yaml over a discovery. Pure function;
 * outputs findings with evidence by file and line. `.env` evidence names keys only.
 */
import type { DiscoveryData, Severity } from '@keelson/shared';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const ruleSchema = z.object({
  id: z.string(),
  title: z.string(),
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']),
  targets: z.array(
    z.enum(['hooks', 'ci-hooks', 'workflows', 'cron', 'config', 'env', 'database', 'layout']),
  ),
  pattern: z.string().optional(),
  check: z
    .enum([
      'sudo_allowlist',
      'empty_known_hosts',
      'env_bitnami',
      'app_debug',
      'env_duplicates',
      'db_root_user',
      'deploy_lock',
    ])
    .optional(),
  requires: z.string().optional(),
  ignoreComments: z.boolean().default(false),
  blocking: z.boolean().default(false),
  message: z.string(),
  fix: z.string(),
});
export type DriftRule = z.infer<typeof ruleSchema>;

export const driftRulesSchema = z.object({ version: z.literal(1), rules: z.array(ruleSchema) });

export function loadDriftRules(yamlText: string): DriftRule[] {
  return driftRulesSchema.parse(parseYaml(yamlText)).rules;
}

export interface DriftFinding {
  rule: string;
  title: string;
  severity: Severity;
  blocking: boolean;
  message: string;
  fix: string;
  evidence: { file?: string; line?: number; text?: string; keys?: string[] }[];
}

/** Scripts that run on the CI runner rather than the server. */
const CI_SIDE = new Set(['prepare.sh']);

interface TextFile {
  file: string;
  content: string;
}

function filesFor(
  d: DiscoveryData,
  target: DriftRule['targets'][number],
  extraWorkflows: TextFile[],
): TextFile[] {
  switch (target) {
    case 'hooks':
      return d.pipeline.hooks
        .filter((h) => !CI_SIDE.has(h.name))
        .map((h) => ({ file: h.path, content: h.content }));
    case 'ci-hooks':
      return d.pipeline.hooks
        .filter((h) => CI_SIDE.has(h.name))
        .map((h) => ({ file: h.path, content: h.content }));
    case 'workflows':
      return [
        ...d.pipeline.workflows.map((w) => ({ file: w.path, content: w.content })),
        ...extraWorkflows,
      ];
    case 'cron':
      return [
        ...Object.entries(d.pipeline.crontabs).map(([user, l]) => ({
          file: `crontab (${user})`,
          content: l.join('\n'),
        })),
        { file: '/etc/crontab and /etc/cron.d', content: d.pipeline.cronD.join('\n') },
      ];
    case 'config':
      return [
        {
          file: 'config/*.php',
          content: d.pipeline.driftHits.filter((h) => /\/config\//.test(h)).join('\n'),
        },
      ];
    default:
      return [];
  }
}

const isComment = (line: string) => /^\s*#/.test(line);
const inEcho = (line: string, index: number) => {
  const before = line.slice(0, index);
  return /\becho\s+["']/.test(before) || /::(warning|error)::/.test(before);
};

function matchPattern(rule: DriftRule, file: TextFile) {
  if (rule.requires && !file.content.includes(rule.requires)) return [];
  const re = new RegExp(rule.pattern!);
  const hits: { file: string; line: number; text: string }[] = [];
  file.content.split('\n').forEach((line, i) => {
    if (rule.ignoreComments && isComment(line)) return;
    const m = re.exec(line);
    if (!m) return;
    if (rule.ignoreComments && inEcho(line, m.index)) return;
    hits.push({ file: file.file, line: i + 1, text: line.trim().slice(0, 240) });
  });
  return hits;
}

function sudoHits(file: TextFile, allowlist: string[]) {
  const hits: { file: string; line: number; text: string }[] = [];
  file.content.split('\n').forEach((line, i) => {
    if (isComment(line)) return;
    const m = /(^|[;&|(]\s*|\s)sudo\s+(-n\s+)?(.+)$/.exec(line);
    if (!m || inEcho(line, m.index)) return;
    const cmd = m[3]!.replace(/\s*(2>|>|\|\||&&|;).*$/, '').trim();
    const allowed = allowlist.some(
      (a) => cmd.startsWith(a.replace(/^\/usr\/bin\//, '')) || cmd.startsWith(a),
    );
    if (!allowed) hits.push({ file: file.file, line: i + 1, text: line.trim().slice(0, 240) });
  });
  return hits;
}

function emptyKnownHosts(file: TextFile) {
  const hits: { file: string; line: number; text: string }[] = [];
  file.content.split('\n').forEach((line, i) => {
    if (/ssh_known_hosts:\s*(""|''|)\s*$/.test(line))
      hits.push({ file: file.file, line: i + 1, text: line.trim() });
  });
  return hits;
}

export interface DriftOptions {
  /** Commands the deploy user may run with sudo (profile sudoAllowlist). */
  sudoAllowlist?: string[];
  /** Workflow files read from GitHub (they are not on the server). */
  workflows?: TextFile[];
}

export function scanDrift(
  d: DiscoveryData,
  rules: DriftRule[],
  opts: DriftOptions = {},
): DriftFinding[] {
  const out: DriftFinding[] = [];
  const allow = opts.sudoAllowlist ?? [
    '/usr/bin/systemctl reload php8.3-fpm',
    '/usr/bin/systemctl reload nginx',
    'systemctl reload',
  ];
  const appEnv = d.app.env.find((e) => e.key === 'APP_ENV')?.value ?? d.app.config['app.env'];
  for (const rule of rules) {
    const evidence: DriftFinding['evidence'] = [];
    if (rule.pattern) {
      for (const t of rule.targets)
        for (const f of filesFor(d, t, opts.workflows ?? []))
          evidence.push(...matchPattern(rule, f));
    } else {
      switch (rule.check) {
        case 'sudo_allowlist':
          for (const f of filesFor(d, 'hooks', [])) evidence.push(...sudoHits(f, allow));
          break;
        case 'empty_known_hosts':
          for (const f of filesFor(d, 'workflows', opts.workflows ?? []))
            evidence.push(...emptyKnownHosts(f));
          break;
        case 'env_bitnami': {
          const keys = d.app.env.filter((e) => e.referencesBitnami).map((e) => e.key);
          if (keys.length) evidence.push({ file: d.app.envFile ?? '.env', keys });
          break;
        }
        case 'app_debug': {
          const debug =
            d.app.env.find((e) => e.key === 'APP_DEBUG')?.value ?? d.app.config['app.debug'];
          if (String(debug).toLowerCase() === 'true' && appEnv && appEnv !== 'local')
            evidence.push({
              file: d.app.envFile ?? '.env',
              keys: ['APP_DEBUG'],
              text: `APP_ENV=${appEnv}`,
            });
          break;
        }
        case 'env_duplicates':
          if (d.app.duplicateEnvKeys.length)
            evidence.push({ file: d.app.envFile ?? '.env', keys: d.app.duplicateEnvKeys });
          break;
        case 'db_root_user':
          if (d.database.appUserIsRoot)
            evidence.push({ text: `Grants for ${d.database.grantsFor}` });
          break;
        case 'deploy_lock':
          if (d.app.lockPresent)
            evidence.push({ file: `${d.app.baseDirectory}/deployment-currently-running` });
          break;
      }
    }
    if (evidence.length) {
      out.push({
        rule: rule.id,
        title: rule.title,
        severity: rule.severity,
        blocking: rule.blocking,
        message: rule.message,
        fix: rule.fix,
        evidence,
      });
    }
  }
  return out;
}
