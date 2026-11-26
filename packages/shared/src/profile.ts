/**
 * Server profile (Part B.1, G.2): a versioned, validated description of how a server should be built.
 */
import { z } from 'zod';

const absPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]*$/, 'Use an absolute path.')
  .refine((p) => !p.includes('..'), 'The path cannot contain "..".');

export const tunnelSchema = z.object({
  name: z.string().regex(/^[a-z0-9-]+$/),
  peer: z.ipv4(),
  identity: z.string().optional(),
  innerAddress: z.string().regex(/^\d+\.\d+\.\d+\.\d+\/\d+$/),
  remoteHosts: z.array(z.ipv4()).min(1),
  pskSecret: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  hostMappings: z.array(z.object({ host: z.string(), ip: z.ipv4() })).default([]),
  enabled: z.boolean().default(false),
});

export const serverProfileSpecSchema = z
  .object({
    name: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'Use lowercase letters, numbers and dashes.'),
    osFamily: z.enum(['ubuntu', 'debian']).default('ubuntu'),
    instance: z.object({
      region: z.string(),
      availabilityZone: z.string(),
      blueprint: z.string(),
      bundle: z.string(),
      staticIp: z.ipv4().optional(),
      staticIpName: z.string().optional(),
      domain: z.string().regex(/^[a-z0-9.-]+$/),
    }),
    ssh: z.object({
      user: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/),
      port: z.number().int().min(1).max(65535).default(22),
    }),
    layout: z.object({
      baseDirectory: absPath
        .refine((p) => !p.endsWith('/'), 'The base directory must not end with a slash.')
        .refine(
          (p) => !/\/current$/.test(p),
          'The base directory must not end in /current; use the directory that contains releases/.',
        ),
      keepReleases: z.number().int().min(2).max(20).default(5),
      releaseNaming: z.enum(['numeric', 'timestamp']).default('numeric'),
    }),
    runtime: z.object({
      phpVersion: z.string().regex(/^\d+\.\d+$/),
      phpExecutable: z.string().regex(/^[a-z0-9.]+$/),
      fpmService: z.string().regex(/^[a-z0-9.@-]+$/),
      fpmSocket: absPath,
      webUser: z.string(),
      deployGroup: z.string(),
      phpIni: z
        .record(z.string().regex(/^[a-z_.]+$/), z.union([z.string(), z.number()]))
        .default({}),
      extensions: z.array(z.string().regex(/^[a-z0-9_]+$/)).min(1),
    }),
    database: z.object({
      engine: z.enum(['mariadb', 'mysql']),
      version: z.string(),
      name: z.string().regex(/^[A-Za-z0-9_]+$/),
      appUser: z
        .string()
        .regex(/^[A-Za-z0-9_]+$/)
        .refine((u) => u !== 'root', 'The app must not use the root database user.'),
    }),
    scheduler: z.object({ user: z.string(), enabledOnlyAfterCutover: z.boolean().default(true) }),
    sudoAllowlist: z
      .array(
        z
          .string()
          .regex(
            /^\/usr\/bin\/systemctl (reload|restart) [a-z0-9.@-]+$/,
            'Only systemctl reload/restart of a named service is allowed.',
          ),
      )
      .default([]),
    ci: z
      .object({
        repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
        hostVariable: z.string(),
        knownHostsSecret: z.string(),
        sshKeySecret: z.string(),
        slackChannel: z.string().optional(),
        /**
         * Branch the migration's pipeline changes go to and test deploys run from, when it is not
         * the default branch (production still deploys from the default branch).
         */
        branch: z
          .string()
          .regex(/^[A-Za-z0-9._/-]{1,100}$/)
          .refine((b) => !b.includes('..') && !b.startsWith('/') && !b.endsWith('/'))
          .optional(),
      })
      .optional(),
    tunnels: z.array(tunnelSchema).default([]),
  })
  .superRefine((p, ctx) => {
    if (p.runtime.phpExecutable !== `php${p.runtime.phpVersion}`) {
      ctx.addIssue({
        code: 'custom',
        path: ['runtime', 'phpExecutable'],
        message: `Use php${p.runtime.phpVersion} to match the PHP version.`,
      });
    }
    if (!p.runtime.fpmService.startsWith(`php${p.runtime.phpVersion}-fpm`)) {
      ctx.addIssue({
        code: 'custom',
        path: ['runtime', 'fpmService'],
        message: `Use php${p.runtime.phpVersion}-fpm.`,
      });
    }
  });

export type ServerProfileSpec = z.infer<typeof serverProfileSpecSchema>;

export const serverProfileSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.number(),
  spec: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
