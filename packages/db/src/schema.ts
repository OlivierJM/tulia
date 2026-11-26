/**
 * Tulia data model (Part E.3). Every table has `id` (uuid), `created_at`, `updated_at`; every table
 * except `workspaces` and `users` is workspace-scoped. Secret material is only ever stored encrypted
 * (`*_enc` columns hold envelope-encrypted JSON from ./crypto).
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const workspaceId = () =>
  uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' });

export const roleEnum = pgEnum('role', ['owner', 'admin', 'operator', 'approver', 'auditor']);
export const connectionKindEnum = pgEnum('connection_kind', ['aws', 'github', 'slack', 'smtp']);
export const tierEnum = pgEnum('tier', ['read', 'additive', 'destructive', 'cutover']);
export const severityEnum = pgEnum('severity', ['critical', 'high', 'medium', 'low', 'info']);
export const serverStatusEnum = pgEnum('server_status', [
  'healthy',
  'attention',
  'blocked',
  'unknown',
  'running',
]);
export const runStateEnum = pgEnum('run_state', [
  'queued',
  'running',
  'waiting_approval',
  'paused',
  'succeeded',
  'failed',
  'cancelled',
  'rolled_back',
]);
export const stepStatusEnum = pgEnum('step_status', [
  'pending',
  'running',
  'waiting_approval',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
]);

// ------------------------------------------------------------------ tenancy and auth

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  isDemo: boolean('is_demo').notNull().default(false),
  /** Non-secret settings: remote host allowlist, notification preferences, wizard progress. */
  settings: jsonb('settings').$type<WorkspaceSettings>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export interface WorkspaceSettings {
  remoteAllowlist?: string[];
  wizard?: { completedSteps: string[]; skippedSteps: string[]; finishedAt?: string };
  notifications?: { emailRecipients?: string[]; slackChannel?: string; events?: string[] };
  approvalTtlHours?: number;
  /** The optional AI advisor, switched on by an owner (also needs TULIA_AI_ADVISOR=1). */
  aiAdvisor?: boolean;
  /** OpenRouter model for this workspace (e.g. `anthropic/claude-sonnet-4.5`); the instance default otherwise. */
  aiModel?: string;
}

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('memberships_workspace_user').on(t.workspaceId, t.userId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** SHA-256 of the session token; the token itself only lives in the cookie. */
    tokenHash: text('token_hash').notNull().unique(),
    csrfToken: text('csrf_token').notNull(),
    /** False until the second factor is verified for users with TOTP enabled. */
    mfaSatisfied: boolean('mfa_satisfied').notNull().default(true),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('sessions_user').on(t.userId)],
);

// ------------------------------------------------------------------ credentials

export const connections = pgTable(
  'connections',
  {
    id: id(),
    workspaceId: workspaceId(),
    kind: connectionKindEnum('kind').notNull(),
    name: text('name').notNull(),
    /** Non-secret configuration (region, repo list, channel). */
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    credentialsEnc: text('credentials_enc'),
    status: text('status').notNull().default('untested'),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastTestMessage: text('last_test_message'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('connections_workspace_kind').on(t.workspaceId, t.kind)],
);

export const secrets = pgTable(
  'secrets',
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    description: text('description'),
    valueEnc: text('value_enc').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('secrets_workspace_name').on(t.workspaceId, t.name)],
);

export const sshKeys = pgTable(
  'ssh_keys',
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    publicKey: text('public_key').notNull(),
    privateKeyEnc: text('private_key_enc').notNull(),
    fingerprint: text('fingerprint').notNull(),
    keyType: text('key_type').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('ssh_keys_workspace_name').on(t.workspaceId, t.name)],
);

// ------------------------------------------------------------------ fleet

export const servers = pgTable(
  'servers',
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    provider: text('provider').notNull().default('lightsail'),
    region: text('region'),
    availabilityZone: text('availability_zone'),
    instanceName: text('instance_name'),
    blueprint: text('blueprint'),
    bundle: text('bundle'),
    publicIp: text('public_ip'),
    staticIpName: text('static_ip_name'),
    osFamily: text('os_family'),
    host: text('host').notNull(),
    port: integer('port').notNull().default(22),
    sshUser: text('ssh_user'),
    sshKeyId: uuid('ssh_key_id').references(() => sshKeys.id, { onDelete: 'set null' }),
    hostKeyType: text('host_key_type'),
    hostKey: text('host_key'),
    hostKeyFingerprint: text('host_key_fingerprint'),
    hostKeyPinnedAt: timestamp('host_key_pinned_at', { withTimezone: true }),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    status: serverStatusEnum('status').notNull().default('unknown'),
    phpVersion: text('php_version'),
    policyStatus: text('policy_status').notNull().default('unknown'),
    lastDiscoveryAt: timestamp('last_discovery_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('servers_workspace_name').on(t.workspaceId, t.name)],
);

export const serverProfiles = pgTable(
  'server_profiles',
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    version: integer('version').notNull(),
    spec: jsonb('spec').$type<Record<string, unknown>>().notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('server_profiles_name_version').on(t.workspaceId, t.name, t.version)],
);

export const profileAssignments = pgTable(
  'profile_assignments',
  {
    id: id(),
    workspaceId: workspaceId(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    profileId: uuid('profile_id')
      .notNull()
      .references(() => serverProfiles.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('profile_assignments_server').on(t.serverId)],
);

export const discoveries = pgTable(
  'discoveries',
  {
    id: id(),
    workspaceId: workspaceId(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    source: text('source').$type<'ssh' | 'upload'>().notNull(),
    /** Sanitized, parsed discovery (no secrets). */
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    reportSha256: text('report_sha256'),
    runId: uuid('run_id'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('discoveries_server_version').on(t.serverId, t.version)],
);

export const findings = pgTable(
  'findings',
  {
    id: id(),
    workspaceId: workspaceId(),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
    migrationId: uuid('migration_id'),
    discoveryId: uuid('discovery_id').references(() => discoveries.id, { onDelete: 'set null' }),
    source: text('source').notNull(),
    rule: text('rule').notNull(),
    severity: severityEnum('severity').notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
    /** open | resolved | accepted */
    status: text('status').notNull().default('open'),
    /** Blocks plan approval while open. */
    blocking: boolean('blocking').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('findings_server').on(t.serverId),
    index('findings_workspace_status').on(t.workspaceId, t.status),
  ],
);

// ------------------------------------------------------------------ migrations, plans, approvals

export const migrations = pgTable('migrations', {
  id: id(),
  workspaceId: workspaceId(),
  name: text('name').notNull(),
  sourceServerId: uuid('source_server_id')
    .notNull()
    .references(() => servers.id, { onDelete: 'restrict' }),
  targetServerId: uuid('target_server_id').references(() => servers.id, { onDelete: 'restrict' }),
  profileId: uuid('profile_id').references(() => serverProfiles.id, { onDelete: 'restrict' }),
  kit: text('kit').notNull().default('laravel-release'),
  /** discover | plan | prepare | restore | rehearse | cutover | monitor | done */
  stage: text('stage').notNull().default('discover'),
  status: serverStatusEnum('status').notNull().default('unknown'),
  /** Wizard draft and non-secret migration settings. */
  draft: jsonb('draft').$type<Record<string, unknown>>().notNull().default({}),
  signedOffAt: timestamp('signed_off_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const plans = pgTable(
  'plans',
  {
    id: id(),
    workspaceId: workspaceId(),
    /** A plan belongs to a migration, or (a server action) to one server. Exactly one is set. */
    migrationId: uuid('migration_id').references(() => migrations.id, { onDelete: 'cascade' }),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    steps: jsonb('steps').$type<unknown[]>().notNull(),
    /** draft | approval_requested | approved | superseded */
    status: text('status').notNull().default('draft'),
    reasons: jsonb('reasons').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('plans_migration_version').on(t.migrationId, t.version),
    uniqueIndex('plans_server_version').on(t.serverId, t.version),
    check('plans_owner', sql`num_nonnulls(${t.migrationId}, ${t.serverId}) = 1`),
  ],
);

export const approvals = pgTable(
  'approvals',
  {
    id: id(),
    workspaceId: workspaceId(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    planVersion: integer('plan_version').notNull(),
    /** Null for a plan-wide (additive) approval; set for individual destructive/cutover approvals. */
    stepKey: text('step_key'),
    operationId: text('operation_id'),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
    tier: tierEnum('tier').notNull(),
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
    decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
    /** pending | approved | rejected */
    decision: text('decision').notNull().default('pending'),
    comment: text('comment'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
    invalidatedReason: text('invalidated_reason'),
    /** Set when a destructive approval has been used by a run; it cannot be used twice. */
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    /** The run that used it. A group approval (cutover, rollback) covers every step of that run. */
    consumedRunId: uuid('consumed_run_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('approvals_plan').on(t.planId),
    index('approvals_workspace_decision').on(t.workspaceId, t.decision),
  ],
);

// ------------------------------------------------------------------ runs

export const runs = pgTable(
  'runs',
  {
    id: id(),
    workspaceId: workspaceId(),
    kind: text('kind').$type<'operation' | 'plan' | 'workflow'>().notNull(),
    title: text('title').notNull(),
    migrationId: uuid('migration_id').references(() => migrations.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id').references(() => plans.id, { onDelete: 'set null' }),
    planVersion: integer('plan_version'),
    /** For workflow runs: cutover | rollback | rehearsal | prepare | restore | backup. */
    workflow: text('workflow'),
    operationId: text('operation_id'),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
    state: runStateEnum('state').notNull().default('queued'),
    input: jsonb('input').$type<Record<string, unknown>>().notNull().default({}),
    summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('runs_workspace_created').on(t.workspaceId, t.createdAt),
    index('runs_migration').on(t.migrationId),
  ],
);

export const runSteps = pgTable(
  'run_steps',
  {
    id: id(),
    workspaceId: workspaceId(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    stepKey: text('step_key').notNull(),
    title: text('title').notNull(),
    operationId: text('operation_id').notNull(),
    /** source | target | none: resolved to the migration's server when the step starts. */
    role: text('role'),
    tier: tierEnum('tier').notNull(),
    serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
    status: stepStatusEnum('status').notNull().default('pending'),
    attempt: integer('attempt').notNull().default(0),
    idempotencyKey: text('idempotency_key').notNull(),
    scriptHash: text('script_hash'),
    inputHash: text('input_hash'),
    input: jsonb('input').$type<Record<string, unknown>>().notNull().default({}),
    /** Redacted combined output. */
    output: text('output').notNull().default(''),
    result: jsonb('result').$type<Record<string, unknown>>(),
    changes: jsonb('changes').$type<string[]>().notNull().default([]),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('run_steps_run_position').on(t.runId, t.position)],
);

/** Ordered event stream per run, for SSE with Last-Event-ID resume. */
export const runEvents = pgTable(
  'run_events',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    workspaceId: workspaceId(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('run_events_run_seq').on(t.runId, t.seq)],
);

// ------------------------------------------------------------------ backups and rehearsals

export const backups = pgTable('backups', {
  id: id(),
  workspaceId: workspaceId(),
  migrationId: uuid('migration_id').references(() => migrations.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').references(() => servers.id, { onDelete: 'set null' }),
  runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
  kind: text('kind').$type<'database' | 'files' | 'release'>().notNull(),
  manifest: jsonb('manifest').$type<Record<string, unknown>>().notNull(),
  checksums: jsonb('checksums').$type<Record<string, string>>().notNull().default({}),
  location: text('location').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  verifyResult: jsonb('verify_result').$type<Record<string, unknown>>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const rehearsals = pgTable('rehearsals', {
  id: id(),
  workspaceId: workspaceId(),
  migrationId: uuid('migration_id')
    .notNull()
    .references(() => migrations.id, { onDelete: 'cascade' }),
  planVersion: integer('plan_version').notNull(),
  runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
  githubRunId: text('github_run_id'),
  githubRunUrl: text('github_run_url'),
  /** queued | running | passed | failed */
  status: text('status').notNull().default('queued'),
  checks: jsonb('checks')
    .$type<{ name: string; passed: boolean; detail?: string }[]>()
    .notNull()
    .default([]),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ------------------------------------------------------------------ audit

/** Append-only (a trigger rejects UPDATE and DELETE; see migration 0001). */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id'),
    actorLabel: text('actor_label').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ip: text('ip'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('audit_events_workspace_at').on(t.workspaceId, t.at)],
);

/** In-app notifications (bell). Email/Slack delivery is recorded in metadata. */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    workspaceId: workspaceId(),
    event: text('event').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    link: text('link'),
    readAt: timestamp('read_at', { withTimezone: true }),
    delivery: jsonb('delivery').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('notifications_workspace_created').on(t.workspaceId, t.createdAt)],
);
