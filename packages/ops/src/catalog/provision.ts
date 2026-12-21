/**
 * Target provisioning (Part F Phase 5). Every file is rendered from a template in templates/ and
 * validated on the server before it is installed.
 */
import { auditEvents, migrations, secrets, servers, sshKeys, workspaces } from '@tulia/db';
import { randomToken } from '@tulia/db/crypto';
import { and, eq, ilike } from 'drizzle-orm';
import { z } from 'zod';
import { generateEd25519, inspectPrivateKey } from '../ssh/keys';
import { render } from '../templates';
import { runScript } from './remote';
import { need, results } from './results';
import { type AnyOperation, defineOperation, type OpContext } from './types';

const b64 = (s: string) => Buffer.from(s).toString('base64');
const absPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]*$/)
  .refine((p) => !p.includes('..') && !p.endsWith('/'));
const unixName = z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/);
const profileName = z.string().default('server profile');

export const CREATE_INSTANCE = defineOperation({
  id: 'CREATE_INSTANCE',
  title: 'Create the new server',
  description:
    'Creates a Lightsail instance from the profile blueprint and bundle with Tulia tags, opens only ports 22, 80 and 443, registers it in the fleet, pins its host key from the Lightsail API and adds its address to Allowed servers.',
  tier: 'additive',
  kind: 'api',
  input: z.object({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    region: z.string(),
    availabilityZone: z.string(),
    blueprint: z.string(),
    bundle: z.string(),
    ports: z.array(z.number().int()).default([22, 80, 443]),
  }),
  output: z.object({
    serverId: z.uuid(),
    publicIp: z.string().nullable(),
    fingerprint: z.string(),
  }),
  timeoutMs: 900_000,
  allowedPaths: [],
  privilege: 'user',
  retries: 0,
  idempotencyKey: (i) => `create-instance:${i.name}`,
  execute: async (input, ctx) => {
    const ls = await ctx.lightsail();
    let inst = await ls.getInstance(input.region, input.name);
    if (inst) ctx.log(`${input.name} already exists in Lightsail; reusing it.`);
    else {
      ctx.log(
        `Creating ${input.name} (${input.blueprint}, ${input.bundle}) in ${input.availabilityZone}…`,
      );
      inst = await ls.createInstance(input.region, {
        name: input.name,
        availabilityZone: input.availabilityZone,
        blueprintId: input.blueprint,
        bundleId: input.bundle,
        tags: {
          'managed-by': 'tulia',
          ...(ctx.roles.migrationId ? { 'tulia-migration': ctx.roles.migrationId } : {}),
        },
      });
    }
    await ls.setFirewall(input.region, input.name, input.ports);
    ctx.log(`Firewall: ${input.ports.join(', ')}`);
    // Lightsail reports host keys only once the instance has booted and SSH has started, which can
    // take a few minutes after it reaches "running". Keep asking until then.
    const waitMs = ls.kind === 'fake' ? 10 : 10_000;
    const deadline = Date.now() + 10 * 60_000;
    let keys: Awaited<ReturnType<typeof ls.getHostKeys>> = [];
    let lastError = '';
    for (;;) {
      try {
        keys = await ls.getHostKeys(input.region, input.name);
        lastError = '';
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
      if (keys.length || Date.now() >= deadline || ctx.signal.aborted) break;
      ctx.log('Waiting for Lightsail to report the host key…');
      await new Promise((r) => setTimeout(r, waitMs));
    }
    const hk = keys.find((k) => k.algorithm.includes('ed25519')) ?? keys[0];
    if (!hk)
      throw new Error(
        `Lightsail did not report a host key for ${input.name} within 10 minutes${lastError ? ` (${lastError})` : ''}. Run this step again to retry; it reuses the instance.`,
      );
    // The instance uses the region's default key pair: reuse the workspace key registered for it.
    const [key] = await ctx.db
      .select()
      .from(sshKeys)
      .where(and(eq(sshKeys.workspaceId, ctx.workspaceId), ilike(sshKeys.name, '%default%')))
      .limit(1);
    let [row] = await ctx.db
      .select()
      .from(servers)
      .where(and(eq(servers.workspaceId, ctx.workspaceId), eq(servers.name, input.name)));
    const values = {
      workspaceId: ctx.workspaceId,
      name: input.name,
      provider: 'lightsail',
      region: input.region,
      availabilityZone: input.availabilityZone,
      instanceName: input.name,
      blueprint: input.blueprint,
      bundle: input.bundle,
      host: inst.publicIp ?? input.name,
      publicIp: inst.publicIp,
      sshUser: inst.username,
      sshKeyId: key?.id ?? ctx.roles.source?.sshKeyId ?? null,
      hostKeyType: hk.algorithm,
      hostKey: hk.publicKey,
      hostKeyFingerprint: hk.fingerprint,
      hostKeyPinnedAt: new Date(),
      tags: ['tulia'],
    };
    if (row)
      [row] = await ctx.db.update(servers).set(values).where(eq(servers.id, row.id)).returning();
    else [row] = await ctx.db.insert(servers).values(values).returning();
    if (ctx.roles.migrationId)
      await ctx.db
        .update(migrations)
        .set({ targetServerId: row!.id })
        .where(eq(migrations.id, ctx.roles.migrationId));
    // The approved plan created this instance and its host key came from the Lightsail API, so its
    // address goes on Allowed servers; the later steps of the migration need it. Audited.
    const changes = [`Created Lightsail instance ${input.name}`];
    const host = row!.host;
    const [ws] = await ctx.db.select().from(workspaces).where(eq(workspaces.id, ctx.workspaceId));
    if (ws && !(ws.settings.remoteAllowlist ?? []).includes(host)) {
      await ctx.db
        .update(workspaces)
        .set({
          settings: {
            ...ws.settings,
            remoteAllowlist: [...(ws.settings.remoteAllowlist ?? []), host],
          },
        })
        .where(eq(workspaces.id, ctx.workspaceId));
      await ctx.db.insert(auditEvents).values({
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorId,
        actorLabel: ctx.actorId ? 'user' : 'system',
        action: 'workspace.allowlist_added',
        targetType: 'server',
        targetId: row!.id,
        metadata: { host, reason: 'created by CREATE_INSTANCE', runId: ctx.runId },
      });
      changes.push(`Added ${host} to Allowed servers`);
      ctx.log(`Added ${host} to Allowed servers.`);
    }
    ctx.log(
      `Registered ${input.name} (${inst.publicIp}) with host key ${hk.fingerprint} from the Lightsail API.`,
    );
    return {
      output: { serverId: row!.id, publicIp: inst.publicIp, fingerprint: hk.fingerprint },
      changes,
    };
  },
});

export const PROVISION_BASE = defineOperation({
  id: 'PROVISION_BASE',
  title: 'Provision the base system',
  description:
    'Applies updates; installs acl, unattended-upgrades, fail2ban, ufw and certbot; allows only SSH, HTTP and HTTPS; disables password and root SSH login; sets the time zone; adds swap when RAM is below 2 GB; removes blueprint extras such as phpMyAdmin.',
  tier: 'additive',
  kind: 'ssh',
  script: 'provision-base.sh',
  input: z.object({
    timezone: z.string().default('UTC'),
    swapIfRamBelowMb: z.number().int().default(8192),
    sshPort: z.number().int().default(22),
  }),
  output: z.object({ ufw: z.string(), ramMb: z.number() }),
  timeoutMs: 1_800_000,
  allowedPaths: ['/etc/ssh/sshd_config.d', '/etc/apt/apt.conf.d', '/swapfile', '/etc/ufw'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (_i, s) => `provision-base:${s?.id}`,
  args: (i) => [i.timezone, String(i.swapIfRamBelowMb), String(i.sshPort)],
  parse: (stdout) => {
    const r = results(stdout);
    return { ufw: r.ufw ?? 'unknown', ramMb: Number(r.ram_mb ?? 0) };
  },
});

export const INSTALL_PHP = defineOperation({
  id: 'INSTALL_PHP',
  title: 'Install PHP',
  description:
    "Installs PHP-FPM and CLI at the profile's branch from ppa:ondrej/php with the profile's extensions, writes the php.ini settings and an FPM pool sized from RAM, validates with php-fpm -t and restarts FPM, and stops and disables any other PHP-FPM version. Points the php command (and phar, phpize, php-config) at the profile's branch and blocks other PHP branches in apt, so a later upgrade cannot install a newer PHP or switch the CLI to it. Unattended upgrades include the PPA.",
  tier: 'additive',
  kind: 'ssh',
  script: 'install-php.sh',
  input: z.object({
    version: z.string().regex(/^8\.\d$/),
    extensions: z.array(z.string().regex(/^[a-z0-9_]+$/)).min(1),
    ini: z
      .record(
        z.string().regex(/^[a-z_.]+$/),
        z.union([z.string().regex(/^[A-Za-z0-9./_-]+$/), z.number()]),
      )
      .default({}),
    webUser: unixName.default('www-data'),
    fpmSocket: absPath.optional(),
    profileName,
  }),
  output: z.object({ version: z.string() }),
  timeoutMs: 1_800_000,
  allowedPaths: ['/etc/php', '/etc/apt/sources.list.d', '/etc/apt/apt.conf.d'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `install-php:${s?.id}:${i.version}`,
  args: (i) => {
    const socket = i.fpmSocket ?? `/run/php/php${i.version}-fpm.sock`;
    const pool = render('php-fpm/pool.conf.hbs', {
      profileName: i.profileName,
      webUser: i.webUser,
      fpmSocket: socket,
    });
    const ini = render('php/tulia.ini.hbs', { profileName: i.profileName, ini: i.ini });
    return [
      i.version,
      i.extensions.join(' '),
      b64(pool),
      b64(ini),
      i.webUser,
      String(fpmWorkerMb(i.ini.memory_limit)),
    ];
  },
  parse: (stdout) => ({ version: need(results(stdout), 'version') }),
  persist: async (out, _i, ctx) => {
    await ctx.db
      .update(servers)
      .set({ phpVersion: out.version })
      .where(eq(servers.id, ctx.server!.id));
  },
  changes: (out) => [`PHP ${out.version} is installed`],
});

async function storeSecret(ctx: OpContext, name: string, value: string, description: string) {
  const valueEnc = await ctx.vault.encrypt(value);
  const [existing] = await ctx.db
    .select()
    .from(secrets)
    .where(and(eq(secrets.workspaceId, ctx.workspaceId), eq(secrets.name, name)));
  if (existing)
    await ctx.db
      .update(secrets)
      .set({ valueEnc, version: existing.version + 1 })
      .where(eq(secrets.id, existing.id));
  else
    await ctx.db
      .insert(secrets)
      .values({ workspaceId: ctx.workspaceId, name, description, valueEnc });
}

export function dbPasswordSecretName(serverName: string, user: string) {
  return `db-password.${serverName}.${user}`;
}

export const INSTALL_DATABASE = defineOperation({
  id: 'INSTALL_DATABASE',
  title: 'Install the database',
  description:
    'Installs MariaDB at the profile version, creates the app database (utf8mb4_unicode_ci) and a least-privilege app user. The generated password is stored encrypted as a workspace secret and never shown.',
  tier: 'additive',
  kind: 'ssh',
  script: 'install-database.sh',
  input: z.object({
    engine: z.enum(['mariadb']).default('mariadb'),
    version: z.string(),
    name: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    appUser: z.string().regex(/^[A-Za-z0-9_]{1,32}$/),
  }),
  output: z.object({ version: z.string(), passwordSecret: z.string() }),
  timeoutMs: 1_200_000,
  allowedPaths: ['/var/lib/mysql', '/etc/mysql'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `install-db:${s?.id}:${i.name}`,
  args: (i) => [i.name, i.appUser],
  stdinIsSecret: true,
  stdin: async (i, ctx) => {
    const name = dbPasswordSecretName(ctx.server!.name, i.appUser);
    let pw: string;
    try {
      pw = await ctx.secret(name);
    } catch {
      pw = await randomToken(24);
      ctx.redactor.addSecret(pw);
      await storeSecret(ctx, name, pw, `Database password for ${i.appUser} on ${ctx.server!.name}`);
    }
    return pw;
  },
  parse: (stdout, i, ctx) => ({
    version: need(results(stdout), 'version'),
    passwordSecret: dbPasswordSecretName(ctx.server!.name, i.appUser),
  }),
});

export const CREATE_DEPLOY_USER = defineOperation({
  id: 'CREATE_DEPLOY_USER',
  title: 'Create the deploy user',
  description:
    "Creates the deploy user in the web server's group with its own SSH key (stored encrypted in Tulia for CI) and the base directory with mode 2775. Checks the web user is in exactly one group, as the deploy hook requires.",
  tier: 'additive',
  kind: 'ssh',
  script: 'create-deploy-user.sh',
  input: z.object({ user: unixName, group: unixName, baseDirectory: absPath }),
  output: z.object({ keyName: z.string(), fingerprint: z.string(), webUserGroups: z.number() }),
  timeoutMs: 120_000,
  allowedPaths: ['/home', '/var/www'],
  privilege: 'root',
  retries: 1,
  idempotencyKey: (i, s) => `deploy-user:${s?.id}:${i.user}`,
  args: async (i, ctx) => {
    const keyName = `${i.user}@${ctx.server!.name}`;
    const [existing] = await ctx.db
      .select()
      .from(sshKeys)
      .where(and(eq(sshKeys.workspaceId, ctx.workspaceId), eq(sshKeys.name, keyName)));
    let publicKey = existing?.publicKey;
    if (!existing) {
      const pair = generateEd25519(keyName);
      const info = inspectPrivateKey(pair.privateKey, keyName);
      await ctx.db.insert(sshKeys).values({
        workspaceId: ctx.workspaceId,
        name: keyName,
        publicKey: info.publicKey,
        fingerprint: info.fingerprint,
        keyType: info.keyType,
        privateKeyEnc: await ctx.vault.encrypt(pair.privateKey),
      });
      publicKey = info.publicKey;
      ctx.log(`Generated the deploy key ${keyName} (${info.fingerprint}).`);
    }
    ctx.runState.deployKeyName = keyName;
    return [i.user, i.group, i.baseDirectory, publicKey!];
  },
  parse: async (stdout, i, ctx) => {
    const r = results(stdout);
    const keyName = `${i.user}@${ctx.server!.name}`;
    const [k] = await ctx.db
      .select()
      .from(sshKeys)
      .where(and(eq(sshKeys.workspaceId, ctx.workspaceId), eq(sshKeys.name, keyName)));
    const groups = Number(r.web_user_groups ?? 0);
    if (groups !== 1)
      throw new Error(
        `The web user ${i.group} is in ${groups} groups; the deploy hook needs exactly one.`,
      );
    return { keyName, fingerprint: k?.fingerprint ?? '', webUserGroups: groups };
  },
});

export const WRITE_SUDOERS = defineOperation({
  id: 'WRITE_SUDOERS',
  title: 'Write the sudo allowlist',
  description:
    'Renders /etc/sudoers.d/<user> from the profile allowlist (only systemctl reload/restart of named services), checks it with visudo -cf and installs it atomically with mode 0440.',
  tier: 'additive',
  kind: 'ssh',
  script: 'write-sudoers.sh',
  input: z.object({
    user: unixName,
    commands: z.array(z.string().regex(/^\/usr\/bin\/systemctl (reload|restart) [a-z0-9.@-]+$/)),
    profileName,
  }),
  output: z.object({ lines: z.number() }),
  timeoutMs: 60_000,
  allowedPaths: ['/etc/sudoers.d'],
  privilege: 'root',
  idempotencyKey: (i, s) => `sudoers:${s?.id}:${i.user}`,
  args: (i) => [
    i.user,
    b64(
      render('sudoers/deploy.hbs', {
        profileName: i.profileName,
        user: i.user,
        commands: i.commands,
      }),
    ),
  ],
  parse: (stdout) => ({ lines: Number(results(stdout).lines ?? 0) }),
});

export const WRITE_NGINX_SITE = defineOperation({
  id: 'WRITE_NGINX_SITE',
  title: 'Write the Nginx site',
  description:
    'Renders the Laravel site (HTTP→HTTPS, $realpath_root, PHP-FPM socket, upload limit, 300 s timeout), keeps the previous file, runs nginx -t and reloads; restores the previous file automatically if the check fails. Uses a self-signed certificate until INSTALL_TLS.',
  tier: 'additive',
  kind: 'ssh',
  script: 'write-nginx-site.sh',
  input: z.object({
    domain: z.string().regex(/^[a-z0-9.-]+$/),
    baseDirectory: absPath,
    fpmSocket: absPath,
    uploadLimit: z.string().regex(/^\d+[kKmMgG]?$/),
    tls: z.enum(['self-signed-until-cutover', 'installed']).default('self-signed-until-cutover'),
    certPath: absPath.optional(),
    keyPath: absPath.optional(),
    profileName,
  }),
  output: z.object({ ok: z.boolean() }),
  timeoutMs: 600_000,
  allowedPaths: [
    '/etc/nginx/sites-available',
    '/etc/nginx/sites-enabled',
    '/etc/nginx/conf.d',
    '/var/www/letsencrypt',
  ],
  privilege: 'root',
  idempotencyKey: (i, s) => `nginx:${s?.id}:${i.domain}`,
  args: (i) => [
    i.domain,
    b64(
      render('nginx/laravel-site.conf.hbs', {
        profileName: i.profileName,
        domain: i.domain,
        baseDirectory: i.baseDirectory,
        fpmSocket: i.fpmSocket,
        uploadLimit: i.uploadLimit,
        certPath: i.certPath ?? '/etc/ssl/certs/ssl-cert-snakeoil.pem',
        keyPath: i.keyPath ?? '/etc/ssl/private/ssl-cert-snakeoil.key',
      }),
    ),
  ],
  parse: (stdout) => ({ ok: results(stdout).nginx_ok === '1' }),
});

export const INSTALL_SCHEDULER = defineOperation({
  id: 'INSTALL_SCHEDULER',
  title: 'Install the scheduler (disabled)',
  description:
    "Adds the Laravel schedule:run cron entry to the deploy user's crontab, commented out. ENABLE_SCHEDULER turns it on at go-live so it never runs on two servers.",
  tier: 'additive',
  kind: 'ssh',
  script: 'install-scheduler.sh',
  input: z.object({
    user: unixName,
    baseDirectory: absPath,
    phpExecutable: z.string().regex(/^php[0-9.]*$/),
  }),
  output: z.object({ enabled: z.boolean() }),
  timeoutMs: 120_000,
  allowedPaths: ['/var/spool/cron'],
  privilege: 'root',
  idempotencyKey: (i, s) => `scheduler:${s?.id}:${i.user}`,
  args: (i) => [
    i.user,
    b64(
      render('cron/scheduler.hbs', {
        baseDirectory: i.baseDirectory,
        phpExecutable: i.phpExecutable,
      }),
    ),
  ],
  parse: (stdout) => ({ enabled: results(stdout).enabled !== '0' }),
});

/**
 * Memory to plan per FPM worker, in MB: the php.ini memory_limit (128M, 1G, a byte count), or 128
 * when it is unset or unlimited (-1). Workers can grow to it, so the pool is sized for that.
 */
export function fpmWorkerMb(limit: string | number | undefined): number {
  if (limit === undefined || limit === '' || Number(limit) === -1) return 128;
  const m = /^(\d+)\s*([KMG]?)$/i.exec(String(limit).trim());
  if (!m) return 128;
  const n = Number(m[1]);
  const unit = m[2]!.toUpperCase();
  const mb = unit === 'G' ? n * 1024 : unit === 'M' ? n : unit === 'K' ? n / 1024 : n / 1048576;
  return Math.max(32, Math.round(mb));
}

function schedulerToggle(id: 'ENABLE_SCHEDULER' | 'DISABLE_SCHEDULER', on: boolean) {
  return defineOperation({
    id,
    title: on ? 'Enable the scheduler' : 'Disable the scheduler',
    description: on
      ? 'Uncomments the Laravel schedule:run cron entry for the user on this server only. Run only after it is disabled on the other server.'
      : 'Comments out every schedule:run cron entry for the user on this server, so the scheduler never runs on both servers.',
    tier: 'cutover',
    kind: 'ssh',
    script: 'toggle-scheduler.sh',
    input: z.object({ user: unixName }),
    output: z.object({ active: z.number() }),
    timeoutMs: 60_000,
    allowedPaths: ['/var/spool/cron'],
    privilege: 'root',
    rollback: on ? 'DISABLE_SCHEDULER' : 'ENABLE_SCHEDULER',
    idempotencyKey: (i, s) => `${id}:${s?.id}:${i.user}`,
    args: (i) => [i.user, on ? 'on' : 'off'],
    parse: (stdout) => checkActive(Number(results(stdout).active ?? 0)),
    // Enabling first checks the other server of the migration: never on both at once.
    ...(on
      ? {
          execute: async (i: { user: string }, ctx: OpContext) => {
            if (!ctx.server) throw new Error('ENABLE_SCHEDULER needs a server.');
            const other =
              ctx.server.id === ctx.roles.target?.id
                ? ctx.roles.source
                : ctx.server.id === ctx.roles.source?.id
                  ? ctx.roles.target
                  : null;
            if (other) {
              const st = await runScript(ctx, other, 'toggle-scheduler.sh', [i.user, 'status']);
              if (Number(st.results.active ?? 0) > 0)
                throw new Error(
                  `The scheduler is still active on ${other.name}. Disable it there first: it must never run on both servers.`,
                );
              ctx.log(`✓ The scheduler is off on ${other.name}.`);
            }
            const r = await runScript(ctx, ctx.server, 'toggle-scheduler.sh', [i.user, 'on']);
            return { output: checkActive(Number(r.results.active ?? 0)), changes: r.changes };
          },
        }
      : {}),
  });
  function checkActive(active: number) {
    if (on && active < 1) throw new Error('No schedule:run entry is active after enabling.');
    if (!on && active > 0) throw new Error('A schedule:run entry is still active.');
    return { active };
  }
}

export const ENABLE_SCHEDULER = schedulerToggle('ENABLE_SCHEDULER', true);
export const DISABLE_SCHEDULER = schedulerToggle('DISABLE_SCHEDULER', false);

export const WRITE_LOGROTATE = defineOperation({
  id: 'WRITE_LOGROTATE',
  title: 'Write log rotation',
  description:
    'Rotates storage/logs/*.log weekly, keeps 8, copytruncate, owned by the deploy user and the web group. Checked with logrotate -d.',
  tier: 'additive',
  kind: 'ssh',
  script: 'write-logrotate.sh',
  input: z.object({ baseDirectory: absPath, owner: unixName, group: unixName, profileName }),
  output: z.object({ ok: z.boolean() }),
  timeoutMs: 120_000,
  allowedPaths: ['/etc/logrotate.d'],
  privilege: 'root',
  idempotencyKey: (i, s) => `logrotate:${s?.id}:${i.baseDirectory}`,
  args: (i) => [
    `tulia-${i.baseDirectory.split('/').filter(Boolean).pop()}`,
    b64(
      render('logrotate/laravel.hbs', {
        profileName: i.profileName,
        baseDirectory: i.baseDirectory,
        owner: i.owner,
        group: i.group,
      }),
    ),
  ],
  parse: () => ({ ok: true }),
});

export const provisionOperations: AnyOperation[] = [
  CREATE_INSTANCE,
  PROVISION_BASE,
  INSTALL_PHP,
  INSTALL_DATABASE,
  CREATE_DEPLOY_USER,
  WRITE_SUDOERS,
  WRITE_NGINX_SITE,
  INSTALL_SCHEDULER,
  ENABLE_SCHEDULER,
  DISABLE_SCHEDULER,
  WRITE_LOGROTATE,
];
