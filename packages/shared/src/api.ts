/**
 * API contracts shared by the API (validation, OpenAPI) and the web app (types). Plain Zod schemas;
 * never include secret values in a response schema.
 */
import { z } from 'zod';
import { roles } from './roles';
import { severities, statuses, tiers } from './status';

export const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof errorSchema>;

export const idParam = z.object({ id: z.uuid() });

export const cursorQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

// ------------------------------------------------------------------ setup and auth

export const passwordSchema = z
  .string()
  .min(12, 'Use at least 12 characters.')
  .max(256, 'Use at most 256 characters.');

export const setupStatusSchema = z.object({
  needsSetup: z.boolean(),
  demoEnabled: z.boolean(),
  fakeIntegrations: z.boolean(),
  version: z.string(),
});

export const setupRequestSchema = z.object({
  token: z.string().min(10),
  workspaceName: z.string().trim().min(2).max(80),
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  password: passwordSchema,
  demo: z.boolean().default(false),
});

export const loginRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(256),
  totp: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
});

export const sessionSchema = z.object({
  user: z.object({ id: z.uuid(), name: z.string(), email: z.string(), totpEnabled: z.boolean() }),
  workspace: z.object({ id: z.uuid(), name: z.string(), slug: z.string(), isDemo: z.boolean() }),
  workspaces: z.array(z.object({ id: z.uuid(), name: z.string(), role: z.enum(roles) })),
  role: z.enum(roles),
  csrfToken: z.string(),
  permissions: z.array(z.string()),
});
export type SessionInfo = z.infer<typeof sessionSchema>;

export const totpEnrollSchema = z.object({ secret: z.string(), otpauthUrl: z.string() });
export const totpVerifySchema = z.object({ code: z.string().regex(/^\d{6}$/) });

// ------------------------------------------------------------------ members

export const memberSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: z.enum(roles),
  totpEnabled: z.boolean(),
  lastLoginAt: z.string().nullable(),
});
export type Member = z.infer<typeof memberSchema>;

export const createMemberSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email(),
  role: z.enum(roles),
  password: passwordSchema,
});

export const updateMemberSchema = z.object({ role: z.enum(roles) });

// ------------------------------------------------------------------ servers and keys

export const hostSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.:-]+$/, 'Use a hostname or an IP address.');

export const serverSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  provider: z.string(),
  region: z.string().nullable(),
  availabilityZone: z.string().nullable(),
  instanceName: z.string().nullable(),
  blueprint: z.string().nullable(),
  bundle: z.string().nullable(),
  publicIp: z.string().nullable(),
  staticIpName: z.string().nullable(),
  osFamily: z.string().nullable(),
  host: z.string(),
  port: z.number(),
  sshUser: z.string().nullable(),
  sshKeyId: z.uuid().nullable(),
  hostKeyType: z.string().nullable(),
  hostKeyFingerprint: z.string().nullable(),
  hostKeyPinnedAt: z.string().nullable(),
  tags: z.array(z.string()),
  status: z.enum(statuses),
  phpVersion: z.string().nullable(),
  policyStatus: z.string(),
  lastDiscoveryAt: z.string().nullable(),
  openFindings: z.number().default(0),
  createdAt: z.string(),
});
export type Server = z.infer<typeof serverSchema>;

const serverName = z
  .string()
  .trim()
  .min(2)
  .max(63)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, numbers and dashes.');

export const createServerSchema = z.object({
  name: serverName,
  host: hostSchema,
  port: z.number().int().min(1).max(65535).default(22),
  sshUser: z
    .string()
    .trim()
    .regex(/^[a-z_][a-z0-9_-]{0,31}$/)
    .optional(),
  sshKeyId: z.uuid().optional(),
  provider: z.string().default('lightsail'),
  region: z.string().optional(),
  availabilityZone: z.string().optional(),
  instanceName: z.string().optional(),
  blueprint: z.string().optional(),
  bundle: z.string().optional(),
  staticIpName: z.string().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
});
export type CreateServerInput = z.infer<typeof createServerSchema>;

export const updateServerSchema = createServerSchema.partial().omit({ host: true, port: true });

export const sshKeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  publicKey: z.string(),
  fingerprint: z.string(),
  keyType: z.string(),
  createdAt: z.string(),
});
export type SshKey = z.infer<typeof sshKeySchema>;

export const createSshKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** OpenSSH private key. Stored encrypted; never returned. */
  privateKey: z.string().min(64).max(16_384),
});

// ------------------------------------------------------------------ connections and secrets

export const connectionSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['aws', 'github', 'slack', 'smtp']),
  name: z.string(),
  config: z.record(z.string(), z.unknown()),
  status: z.string(),
  lastTestedAt: z.string().nullable(),
  lastTestMessage: z.string().nullable(),
  hasCredentials: z.boolean(),
});
export type Connection = z.infer<typeof connectionSchema>;

export const awsConnectionInput = z.object({
  accessKeyId: z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{16,128}$/, 'This does not look like an access key ID.'),
  secretAccessKey: z.string().trim().min(16).max(128),
  region: z.string().trim().default('eu-central-1'),
});

export const githubConnectionInput = z.object({
  token: z.string().trim().min(20).max(400),
  repos: z.array(z.string().regex(/^[\w.-]+\/[\w.-]+$/)).default([]),
});

export const slackConnectionInput = z.object({
  webhookUrl: z.url().refine((u) => u.startsWith('https://'), 'Use the https webhook URL.'),
  channel: z.string().default('#devops'),
});

export const secretMetaSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  version: z.number(),
  updatedAt: z.string(),
});
export type SecretMeta = z.infer<typeof secretMetaSchema>;

export const upsertSecretSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]{1,80}$/),
  description: z.string().max(200).optional(),
  value: z.string().min(1).max(65_536),
});

// ------------------------------------------------------------------ audit, findings

export const auditEventSchema = z.object({
  id: z.uuid(),
  actorLabel: z.string(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  ip: z.string().nullable(),
  at: z.string(),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;

export const findingSchema = z.object({
  id: z.uuid(),
  serverId: z.uuid().nullable(),
  serverName: z.string().nullable().optional(),
  migrationId: z.uuid().nullable(),
  source: z.string(),
  rule: z.string(),
  severity: z.enum(severities),
  title: z.string(),
  message: z.string(),
  evidence: z.record(z.string(), z.unknown()),
  status: z.string(),
  blocking: z.boolean(),
  createdAt: z.string(),
});
export type Finding = z.infer<typeof findingSchema>;

export const tierSchema = z.enum(tiers);
