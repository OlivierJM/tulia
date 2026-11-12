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

  it('needs one plan approval, one per destructive step, and one per cutover/rollback group', () => {
    const a = approvalsNeeded(plan.steps);
    expect(a.planWide).toBe(true);
    expect(a.individual.map((s) => s.key)).toEqual([
      'restore.restore_database',
      'cutover',
      'cutover.restore_database',
      'rollback',
    ]);
    expect(a.individual.find((s) => s.key === 'cutover')?.why).toContain('Move the static IP');
  });

  it('never has the scheduler enabled on both servers through cutover and rollback', () => {
    const on = { source: true, target: false };
    for (const s of plan.steps.filter((x) => x.stage === 'cutover' || x.stage === 'rollback')) {
      if (s.operationId === 'ENABLE_SCHEDULER') on[s.server as 'source' | 'target'] = true;
      if (s.operationId === 'DISABLE_SCHEDULER') on[s.server as 'source' | 'target'] = false;
      expect(on.source && on.target, s.key).toBe(false);
    }
    expect(on).toEqual({ source: true, target: false });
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

describe('optional IPsec tunnels (G.8)', () => {
  it('adds no tunnel steps for Sekela (tunnels: [])', () => {
    expect(plan.steps.some((s) => s.operationId.includes('IPSEC'))).toBe(false);
  });

  it('configures and checks each tunnel listed in the profile', () => {
    const withTunnel = generatePlan({
      sourceName: 'sekela-staging-bitnami',
      targetName: 'sekela-staging',
      discovery: parseDiscoveryReport(report),
      profile: serverProfileSpecSchema.parse({
        ...(profileTemplate('sekela-staging') as Record<string, unknown>),
        tunnels: [
          {
            name: 'cbe',
            peer: '197.156.127.97',
            innerAddress: '192.168.60.2/32',
            remoteHosts: ['172.30.113.10', '172.30.113.11'],
            pskSecret: 'ipsec-cbe-psk',
            hostMappings: [{ host: 'api.cbebirr.com', ip: '172.30.113.10' }],
          },
        ],
      }),
      targetExists: false,
      findingRules: [],
      kit: 'laravel-release',
    });
    const configure = withTunnel.steps.find((s) => s.key === 'prepare.ipsec_cbe')!;
    expect(configure.operationId).toBe('CONFIGURE_IPSEC');
    expect(configure.input.identity).toBe('35.158.230.232');
    expect(configure.input.enabled).toBe(false);
    expect(withTunnel.steps.find((s) => s.key === 'monitor.ipsec_cbe')?.operationId).toBe(
      'CHECK_IPSEC',
    );
    const registry = buildRegistry();
    expect(() => registry.get('CONFIGURE_IPSEC')!.input.parse(configure.input)).not.toThrow();
  });
});
