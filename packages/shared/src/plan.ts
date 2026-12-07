/**
 * Plans (Part B.1): a versioned, ordered list of operations for a migration. Shared so the API,
 * worker and UI agree on stages, tiers and the operation catalog's metadata.
 */
import type { Tier } from './status';

export const stages = [
  'discover',
  'plan',
  'prepare',
  'restore',
  'rehearse',
  'cutover',
  'monitor',
] as const;
export type Stage = (typeof stages)[number];

export const stageLabels: Record<Stage, string> = {
  discover: 'Scan',
  plan: 'Plan',
  prepare: 'Set up new server',
  restore: 'Restore',
  rehearse: 'Test deploys',
  cutover: 'Go live',
  monitor: 'Monitor',
};

/**
 * Plan sections: the stages plus the rollback workflow, approved with the plan and run only if needed,
 * and `server` for a server action (a one-step plan on one server, outside any migration).
 */
export type PlanSection = Stage | 'rollback' | 'server';
export const sectionLabels: Record<PlanSection, string> = {
  ...stageLabels,
  rollback: 'Roll back (only if needed)',
  server: 'Server action',
};

/**
 * Go-live and rollback are each approved once as a group (G.9 step 1), with the server name typed.
 * Destructive steps inside them (the final database restore) still need their own approval.
 */
export const approvalGroups = {
  cutover: { title: 'Go live on the new server', server: 'target' },
  rollback: { title: 'Roll back to the old server', server: 'source' },
} as const;
export type ApprovalGroup = keyof typeof approvalGroups;

/** The approval key that covers a step: its group for cutover-tier steps, else the step itself. */
export function approvalKeyFor(stepKey: string, tier: Tier): string {
  const group = stepKey.split('.')[0] ?? '';
  return tier === 'cutover' && group in approvalGroups ? group : stepKey;
}

export function isApprovalGroup(key: string | null | undefined): key is ApprovalGroup {
  return !!key && key in approvalGroups;
}

export interface OperationMeta {
  title: string;
  tier: Tier;
  /** What can undo it, if anything (shown in review panels). */
  undo: string;
}

/** Every operation in Part E.5, so plans can be generated before each phase implements its script. */
export const operationMeta: Record<string, OperationMeta> = {
  SCAN_HOST_KEY: { title: 'Scan host key', tier: 'read', undo: 'Nothing to undo; reads only.' },
  DISCOVER_SERVER: { title: 'Scan server', tier: 'read', undo: 'Nothing to undo; reads only.' },
  DISCOVER_RUNTIME: {
    title: 'Scan runtime',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  DISCOVER_APP: { title: 'Scan app', tier: 'read', undo: 'Nothing to undo; reads only.' },
  DISCOVER_PIPELINE: {
    title: 'Scan deploy pipeline',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  SCAN_DRIFT: {
    title: 'Check for setup issues',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  CHECK_PHP_POLICY: {
    title: 'Check PHP security policy',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  CHECK_COMPATIBILITY: {
    title: 'Check compatibility',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  CREATE_INSTANCE: {
    title: 'Create the new server',
    tier: 'additive',
    undo: 'Delete the instance in Lightsail (nothing else uses it yet).',
  },
  PROVISION_BASE: {
    title: 'Provision the base system',
    tier: 'additive',
    undo: 'Rebuild the new server from scratch; the old server is untouched.',
  },
  INSTALL_PHP: {
    title: 'Install PHP',
    tier: 'additive',
    undo: 'Remove the PHP packages on the new server.',
  },
  SET_PHP_DEFAULT: {
    title: 'Make a PHP version the default',
    tier: 'additive',
    undo: 'Make the previous PHP version the default again.',
  },
  REMOVE_PHP_BRANCH: {
    title: 'Remove a PHP version',
    tier: 'destructive',
    undo: 'Install that PHP version again; its settings are not restored.',
  },
  INSTALL_DATABASE: {
    title: 'Install the database',
    tier: 'additive',
    undo: 'Drop the app database and user on the new server.',
  },
  CREATE_DEPLOY_USER: {
    title: 'Create the deploy user',
    tier: 'additive',
    undo: 'Delete the deploy user on the new server.',
  },
  WRITE_SUDOERS: {
    title: 'Write the sudo allowlist',
    tier: 'additive',
    undo: 'Remove /etc/sudoers.d/deploy.',
  },
  WRITE_NGINX_SITE: {
    title: 'Write the Nginx site',
    tier: 'additive',
    undo: 'Automatic: the previous file is restored if nginx -t fails.',
  },
  INSTALL_SCHEDULER: {
    title: 'Install the scheduler (disabled)',
    tier: 'additive',
    undo: 'Remove the cron entry.',
  },
  ENABLE_SCHEDULER: {
    title: 'Enable the scheduler',
    tier: 'cutover',
    undo: 'DISABLE_SCHEDULER on the same server.',
  },
  DISABLE_SCHEDULER: {
    title: 'Disable the scheduler',
    tier: 'cutover',
    undo: 'ENABLE_SCHEDULER on the same server.',
  },
  WRITE_LOGROTATE: {
    title: 'Write log rotation',
    tier: 'additive',
    undo: 'Remove the logrotate file.',
  },
  BACKUP_DATABASE: {
    title: 'Back up the database',
    tier: 'additive',
    undo: 'Delete the backup file; the database is only read.',
  },
  BACKUP_FILES: {
    title: 'Back up uploads and storage',
    tier: 'additive',
    undo: 'Delete the archive; the files are only read.',
  },
  VERIFY_BACKUP: {
    title: 'Verify the backup',
    tier: 'read',
    undo: 'Nothing to undo; the scratch database is dropped afterwards.',
  },
  TRANSFER_ARTIFACT: {
    title: 'Transfer the backup',
    tier: 'additive',
    undo: 'Delete the copy on the new server.',
  },
  TRANSFER_SECRET: {
    title: 'Transfer a secret',
    tier: 'additive',
    undo: 'Delete the file on the new server.',
  },
  RESTORE_DATABASE: {
    title: 'Restore the database',
    tier: 'destructive',
    undo: "Restore again from the previous backup of the new server's database.",
  },
  RESTORE_RELEASE: {
    title: 'Restore the release',
    tier: 'additive',
    undo: 'Remove releases/1 and the current link on the new server.',
  },
  APPLY_PERMISSIONS: {
    title: 'Apply permissions',
    tier: 'additive',
    undo: 'Run it again with the previous owner and modes.',
  },
  HEALTH_CHECK: { title: 'Health check', tier: 'read', undo: 'Nothing to undo; reads only.' },
  CHECK_NEW_WRITES: {
    title: 'Check for new writes',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  CHECK_ROW_COUNTS: {
    title: 'Compare database row counts',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  COMPARE_SERVERS: {
    title: 'Compare the old and new servers',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  FREEZE_DEPLOYS: {
    title: 'Pause deploys',
    tier: 'cutover',
    undo: 'Resume deploys (UNFREEZE_DEPLOYS).',
  },
  UNFREEZE_DEPLOYS: {
    title: 'Resume deploys',
    tier: 'cutover',
    undo: 'Pause deploys (FREEZE_DEPLOYS).',
  },
  SET_CI_TARGET: {
    title: 'Point CI at a server',
    tier: 'additive',
    undo: 'Tulia keeps the previous values and restores them on rollback.',
  },
  DISPATCH_REHEARSAL: {
    title: 'Test deploys a deploy',
    tier: 'additive',
    undo: 'Deploys to the new server only; the previous release stays in releases/.',
  },
  MAINTENANCE_ON: { title: 'Maintenance mode on', tier: 'cutover', undo: 'MAINTENANCE_OFF.' },
  MAINTENANCE_OFF: { title: 'Maintenance mode off', tier: 'cutover', undo: 'MAINTENANCE_ON.' },
  FINAL_SYNC: {
    title: 'Final sync of uploads and storage',
    tier: 'cutover',
    undo: 'Files on the new server are overwritten from the old server again on rollback.',
  },
  INSTALL_TLS: {
    title: 'Install the TLS certificate',
    tier: 'additive',
    undo: 'The previous Nginx site is restored if the check fails.',
  },
  MOVE_STATIC_IP: {
    title: 'Move the static IP',
    tier: 'cutover',
    undo: 'MOVE_STATIC_IP back to the old server (rollback).',
  },
  CONFIGURE_IPSEC: {
    title: 'Configure the IPsec tunnel',
    tier: 'additive',
    undo: 'DISABLE_IPSEC.',
  },
  CHECK_IPSEC: {
    title: 'Check the IPsec tunnel',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  DISABLE_IPSEC: { title: 'Disable the IPsec tunnel', tier: 'additive', undo: 'CONFIGURE_IPSEC.' },
};

export interface PlanStep {
  key: string;
  stage: PlanSection;
  operationId: string;
  title: string;
  tier: Tier;
  /** Which server the step runs on. */
  server: 'source' | 'target' | 'none';
  input: Record<string, unknown>;
  /** "Why this step" (plain English, sourced from findings and scan). */
  why: string;
  /** Finding rules this step resolves, for the review panel. */
  resolves: string[];
}

export interface PlanReasons {
  targetPhp: string | null;
  phpReasons: string[];
  facts: string[];
}
