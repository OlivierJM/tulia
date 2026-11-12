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
  discover: 'Discover',
  plan: 'Plan',
  prepare: 'Prepare target',
  restore: 'Restore',
  rehearse: 'Rehearse',
  cutover: 'Cut over',
  monitor: 'Monitor',
};

export interface OperationMeta {
  title: string;
  tier: Tier;
  /** What can undo it, if anything (shown in review panels). */
  undo: string;
}

/** Every operation in Part E.5, so plans can be generated before each phase implements its script. */
export const operationMeta: Record<string, OperationMeta> = {
  SCAN_HOST_KEY: { title: 'Scan host key', tier: 'read', undo: 'Nothing to undo; reads only.' },
  DISCOVER_SERVER: { title: 'Discover server', tier: 'read', undo: 'Nothing to undo; reads only.' },
  DISCOVER_RUNTIME: {
    title: 'Discover runtime',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  DISCOVER_APP: { title: 'Discover app', tier: 'read', undo: 'Nothing to undo; reads only.' },
  DISCOVER_PIPELINE: {
    title: 'Discover deploy pipeline',
    tier: 'read',
    undo: 'Nothing to undo; reads only.',
  },
  SCAN_DRIFT: { title: 'Scan for drift', tier: 'read', undo: 'Nothing to undo; reads only.' },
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
    title: 'Create the target instance',
    tier: 'additive',
    undo: 'Delete the instance in Lightsail (nothing else uses it yet).',
  },
  PROVISION_BASE: {
    title: 'Provision the base system',
    tier: 'additive',
    undo: 'Rebuild the target from scratch; the source is untouched.',
  },
  INSTALL_PHP: {
    title: 'Install PHP',
    tier: 'additive',
    undo: 'Remove the PHP packages on the target.',
  },
  INSTALL_DATABASE: {
    title: 'Install the database',
    tier: 'additive',
    undo: 'Drop the app database and user on the target.',
  },
  CREATE_DEPLOY_USER: {
    title: 'Create the deploy user',
    tier: 'additive',
    undo: 'Delete the deploy user on the target.',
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
    undo: 'Delete the copy on the target.',
  },
  TRANSFER_SECRET: {
    title: 'Transfer a secret',
    tier: 'additive',
    undo: 'Delete the file on the target.',
  },
  RESTORE_DATABASE: {
    title: 'Restore the database',
    tier: 'destructive',
    undo: 'Restore again from the previous backup of the target database.',
  },
  RESTORE_RELEASE: {
    title: 'Restore the release',
    tier: 'additive',
    undo: 'Remove releases/1 and the current link on the target.',
  },
  APPLY_PERMISSIONS: {
    title: 'Apply permissions',
    tier: 'additive',
    undo: 'Run it again with the previous owner and modes.',
  },
  HEALTH_CHECK: { title: 'Health check', tier: 'read', undo: 'Nothing to undo; reads only.' },
  FREEZE_DEPLOYS: { title: 'Freeze deploys', tier: 'cutover', undo: 'UNFREEZE_DEPLOYS.' },
  UNFREEZE_DEPLOYS: { title: 'Unfreeze deploys', tier: 'cutover', undo: 'FREEZE_DEPLOYS.' },
  SET_CI_TARGET: {
    title: 'Point CI at a server',
    tier: 'additive',
    undo: 'Keelson keeps the previous values and restores them on rollback.',
  },
  DISPATCH_REHEARSAL: {
    title: 'Rehearse a deploy',
    tier: 'additive',
    undo: 'Deploys to the target only; the previous release stays in releases/.',
  },
  MAINTENANCE_ON: { title: 'Maintenance mode on', tier: 'cutover', undo: 'MAINTENANCE_OFF.' },
  MAINTENANCE_OFF: { title: 'Maintenance mode off', tier: 'cutover', undo: 'MAINTENANCE_ON.' },
  FINAL_SYNC: {
    title: 'Final sync of uploads and storage',
    tier: 'cutover',
    undo: 'Files on the target are overwritten from the source again on rollback.',
  },
  INSTALL_TLS: {
    title: 'Install the TLS certificate',
    tier: 'additive',
    undo: 'The previous Nginx site is restored if the check fails.',
  },
  MOVE_STATIC_IP: {
    title: 'Move the static IP',
    tier: 'cutover',
    undo: 'MOVE_STATIC_IP back to the source (rollback).',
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
  stage: Stage;
  operationId: string;
  title: string;
  tier: Tier;
  /** Which server the step runs on. */
  server: 'source' | 'target' | 'none';
  input: Record<string, unknown>;
  /** "Why this step" (plain English, sourced from findings and discovery). */
  why: string;
  /** Finding rules this step resolves, for the review panel. */
  resolves: string[];
}

export interface PlanReasons {
  targetPhp: string | null;
  phpReasons: string[];
  facts: string[];
}
