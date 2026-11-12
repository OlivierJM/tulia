import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDiscoveryReport } from '@keelson/analyzers';
import { operationMeta, serverProfileSpecSchema } from '@keelson/shared';
import { describe, expect, it } from 'vitest';
import { buildRegistry } from './catalog';
import { approvalsNeeded, diffPlans, generatePlan } from './plan';
import { profileTemplate } from './profiles';

const root = join(import.meta.dirname, '../../..');
const report = readFileSync(join(root, 'packages/ops/demo/bitnami-source.txt'), 'utf8');
const profile = serverProfileSpecSchema.parse(profileTemplate('sekela-staging'));
const plan = generatePlan({
  sourceName: 'sekela-staging-bitnami',
  targetName: 'sekela-staging',
  discovery: parseDiscoveryReport(report),
  profile,
  targetExists: false,
  findingRules: ['drift.db_root_user', 'php.end_of_life', 'drift.chmod_777'],
  kit: 'laravel-release',
});

describe('plan generator (Sekela staging)', () => {
  it('targets PHP 8.3 with the reason', () => {
    expect(plan.reasons.targetPhp).toBe('8.3');
    expect(plan.reasons.phpReasons.join(' ')).toContain('lcobucci/jwt');
  });

  it('orders stages and follows the G.5 restore order', () => {
    const keys = plan.steps.map((s) => s.key);
    expect(keys.indexOf('prepare.create_instance')).toBeLessThan(
      keys.indexOf('prepare.install_php'),
    );
    expect(keys.indexOf('restore.transfer_env')).toBeLessThan(
      keys.indexOf('restore.restore_release'),
    );
    expect(keys.indexOf('cutover.disable_scheduler_source')).toBeLessThan(
      keys.indexOf('cutover.enable_scheduler_target'),
    );
    expect(keys.indexOf('cutover.enable_scheduler_target')).toBeLessThan(
      keys.indexOf('cutover.move_static_ip'),
    );
    expect(plan.steps.filter((s) => s.operationId === 'DISPATCH_REHEARSAL')).toHaveLength(2);
  });

  it('explains steps from findings', () => {
    const db = plan.steps.find((s) => s.operationId === 'INSTALL_DATABASE')!;
    expect(db.why).toContain('connects as root');
    expect(db.resolves).toEqual(['drift.db_root_user']);
  });

  it('needs one plan approval plus individual destructive and cutover approvals', () => {
    const a = approvalsNeeded(plan.steps);
    expect(a.planWide).toBe(true);
    const ops = a.individual.map((s) => s.operationId);
    expect(ops).toContain('RESTORE_DATABASE');
    expect(ops).toContain('MOVE_STATIC_IP');
    expect(ops).not.toContain('INSTALL_PHP');
  });

  it('diffs versions by step', () => {
    const edited = plan.steps.filter((s) => s.key !== 'prepare.write_logrotate');
    expect(diffPlans(plan.steps, edited).removed.map((s) => s.key)).toEqual([
      'prepare.write_logrotate',
    ]);
  });

  it('keeps the catalog tiers in line with the plan metadata', () => {
    for (const op of buildRegistry().values())
      expect(operationMeta[op.id]?.tier, op.id).toBe(op.tier);
  });
});
