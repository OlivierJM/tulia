/**
 * Operation framework (Part E.5). Every remote action is one of these: typed input and output, a
 * fixed versioned script (hashed), a tier, a timeout and an audit trail. Inputs are validated with
 * Zod and passed to the script as positional arguments; they are never interpolated into shell code.
 */
import type { Db, servers } from '@keelson/db';
import type { GitHubClient, LightsailClient } from '@keelson/integrations';
import type { Tier } from '@keelson/shared';
import type { z } from 'zod';
import type { Redactor } from '../redact';
import type { RemoteExecutor, Target } from '../ssh/executor';

export type Privilege = 'user' | 'sudo-allowlisted' | 'root';

export type ServerRow = typeof servers.$inferSelect;

export interface OpContext {
  db: Db;
  vault: import('@keelson/db/crypto').Vault;
  workspaceId: string;
  /** The server the operation targets (null for workspace-level API operations). */
  server: ServerRow | null;
  executor: RemoteExecutor;
  lightsail: () => Promise<LightsailClient>;
  github: () => Promise<GitHubClient>;
  /** Reads a workspace secret by name (in memory only; the value is added to the redactor). */
  secret: (name: string) => Promise<string>;
  redactor: Redactor;
  log: (line: string) => void;
  signal: AbortSignal;
  /** Values carried between steps of one run (e.g. a backup manifest), never secrets. */
  runState: Record<string, unknown>;
  runId: string | null;
  actorId: string | null;
  /** Throws unless Keelson may touch this server (pinning aside): KEELSON_ALLOW_REMOTE + allowlist. */
  assertRemoteAllowed: () => Promise<void>;
  /** The migration's source and target servers, when the run belongs to a migration. */
  roles: { migrationId: string | null; source: ServerRow | null; target: ServerRow | null };
  /** Connects to another server of the run (pinning and allowlist enforced). */
  connect: (server: ServerRow) => Promise<{ executor: RemoteExecutor; target: Target }>;
  /** In-app + Slack/email notification (filtered by workspace settings). */
  notify: (n: import('@keelson/integrations').Notification) => Promise<void>;
}

export interface OpResult<O> {
  output: O;
  /** Human summary of what changed, by name only ("Installed php8.3-fpm"). */
  changes: string[];
}

export interface OperationDefinition<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
> {
  id: string;
  title: string;
  /** Shown in the UI (Operations catalog, review panels). Plain English. */
  description: string;
  tier: Tier;
  input: I;
  output: O;
  timeoutMs: number;
  /** Paths the script may write; documentation for reviewers and checked by tests. */
  allowedPaths: string[];
  privilege: Privilege;
  /** `ssh` operations run a script; `api` operations call Lightsail/GitHub; `local` run on the worker. */
  kind: 'ssh' | 'api' | 'local';
  /** Script file in packages/ops/scripts (ssh operations). */
  script?: string;
  /** Operation that undoes this one, if any. */
  rollback?: string;
  /** Can be retried automatically on transient failure. Destructive operations never are. */
  retries?: number;
  idempotencyKey: (input: z.infer<I>, server: ServerRow | null) => string;
  /** Builds positional script arguments from the validated input (ssh operations). */
  args?: (input: z.infer<I>, ctx: OpContext) => string[] | Promise<string[]>;
  /** Optional stdin for the script (e.g. a rendered template). Never secrets unless `stdinIsSecret`. */
  stdin?: (input: z.infer<I>, ctx: OpContext) => string | Buffer | Promise<string | Buffer>;
  stdinIsSecret?: boolean;
  /** Parses script output (ssh) into the typed output. */
  parse?: (stdout: string, input: z.infer<I>, ctx: OpContext) => z.infer<O> | Promise<z.infer<O>>;
  /** Runs the operation (api/local operations, or ssh operations that need several calls). */
  execute?: (input: z.infer<I>, ctx: OpContext) => Promise<OpResult<z.infer<O>>>;
  /** Persists results (discoveries, findings, server facts) after success. */
  persist?: (output: z.infer<O>, input: z.infer<I>, ctx: OpContext) => Promise<void>;
  /** Changes reported after success, by name only. */
  changes?: (output: z.infer<O>, input: z.infer<I>) => string[];
}

// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry of operations
export type AnyOperation = OperationDefinition<any, any>;

export function defineOperation<I extends z.ZodType, O extends z.ZodType>(
  op: OperationDefinition<I, O>,
) {
  return op;
}
