/**
 * Plan generator (Part F 3.4): source discovery + target profile + kit → an ordered list of steps
 * with tiers, each with a plain-English "why" sourced from findings and discovery facts. The order
 * follows Part G (provision, then restore in G.5 order, rehearse twice, cut over per G.9, monitor).
 */
import { chooseTargetPhp } from '@keelson/analyzers';
import {
  type DiscoveryData,
  operationMeta,
  type PlanReasons,
  type PlanStep,
  type ServerProfileSpec,
  type Stage,
} from '@keelson/shared';
import { phpPolicy } from './catalog/policy';

export interface PlanInput {
  sourceName: string;
  targetName: string;
  discovery: DiscoveryData;
  profile: ServerProfileSpec;
  /** False when the target instance must be created first (CREATE_INSTANCE). */
  targetExists: boolean;
  /** Open finding rules on the source, used to explain steps. */
  findingRules: string[];
  kit: 'laravel-release';
}

export function generatePlan(p: PlanInput): { steps: PlanStep[]; reasons: PlanReasons } {
  const steps: PlanStep[] = [];
  const d = p.discovery;
  const prof = p.profile;
  const has = (rule: string) => p.findingRules.includes(rule);
  const add = (
    stage: Stage,
    operationId: string,
    server: PlanStep['server'],
    input: Record<string, unknown>,
    why: string,
    resolves: string[] = [],
    key?: string,
    title?: string,
  ) => {
    const meta = operationMeta[operationId];
    if (!meta) throw new Error(`Unknown operation ${operationId}`);
    const k = key ?? `${stage}.${operationId.toLowerCase()}`;
    if (steps.some((s) => s.key === k)) throw new Error(`Duplicate step key ${k}`);
    steps.push({
      key: k,
      stage,
      operationId,
      title: title ?? meta.title,
      tier: meta.tier,
      server,
      input,
      why,
      resolves: resolves.filter(has),
    });
  };

  const choice = chooseTargetPhp(d.app.composer, phpPolicy());
  const base = prof.layout.baseDirectory;
  const srcBase = d.app.baseDirectory ?? '/opt/bitnami/nginx/html';
  const uploadLimit =
    d.web.clientMaxBodySize ?? String(prof.runtime.phpIni.upload_max_filesize ?? '40M');
  const discoverInput = { baseDirectory: srcBase, phpExecutable: 'php' };

  // ---------------------------------------------------------------- discover (read-only)
  for (const op of ['DISCOVER_SERVER', 'DISCOVER_RUNTIME', 'DISCOVER_APP', 'DISCOVER_PIPELINE']) {
    add(
      'discover',
      op,
      'source',
      discoverInput,
      'Refreshes the facts this plan is based on. Reads only.',
    );
  }
  add(
    'discover',
    'SCAN_DRIFT',
    'source',
    {},
    'Lists what the deploy scripts, cron and .env assume about the old server.',
  );
  add(
    'discover',
    'CHECK_COMPATIBILITY',
    'source',
    { targetPhp: prof.runtime.phpVersion, extensions: prof.runtime.extensions },
    choice.reasons.join(' '),
  );

  // ---------------------------------------------------------------- prepare target
  if (!p.targetExists) {
    add(
      'prepare',
      'CREATE_INSTANCE',
      'none',
      {
        name: p.targetName,
        region: prof.instance.region,
        availabilityZone: prof.instance.availabilityZone,
        blueprint: prof.instance.blueprint,
        bundle: prof.instance.bundle,
        ports: [22, 80, 443],
      },
      `A clean Lightsail ${prof.instance.blueprint} instance in ${prof.instance.availabilityZone}, firewall limited to 22, 80 and 443.`,
    );
  }
  add(
    'prepare',
    'PROVISION_BASE',
    'target',
    { timezone: 'UTC', swapIfRamBelowMb: 2048 },
    'Updates, acl, unattended-upgrades, fail2ban, ufw, certbot, SSH hardening (no passwords) and removal of blueprint extras such as phpMyAdmin.',
    ['drift.ssh_known_hosts_empty'],
  );
  add(
    'prepare',
    'INSTALL_PHP',
    'target',
    {
      version: prof.runtime.phpVersion,
      extensions: prof.runtime.extensions,
      ini: prof.runtime.phpIni,
      webUser: prof.runtime.webUser,
      fpmSocket: prof.runtime.fpmSocket,
      profileName: prof.name,
    },
    `The source runs PHP ${d.php.version ?? 'unknown'}${has('php.end_of_life') ? ', which is end of life' : ''}. ${choice.reasons[0] ?? ''} Installed from ppa:ondrej/php and checked against the security floor.`,
    ['php.end_of_life', 'php.below_floor', 'php.unknown'],
  );
  add(
    'prepare',
    'CHECK_PHP_POLICY',
    'target',
    { failIfNonCompliant: true },
    'Stops the plan if the installed PHP is below the security floor.',
    [],
    'prepare.check_php_policy',
  );
  add(
    'prepare',
    'INSTALL_DATABASE',
    'target',
    {
      engine: prof.database.engine,
      version: prof.database.version,
      name: prof.database.name,
      appUser: prof.database.appUser,
    },
    `${prof.database.engine} ${prof.database.version} with a least-privilege ${prof.database.appUser} user${has('drift.db_root_user') ? ': today the app connects as root' : ''}.`,
    ['drift.db_root_user'],
  );
  add(
    'prepare',
    'CREATE_DEPLOY_USER',
    'target',
    { user: prof.ssh.user, group: prof.runtime.deployGroup, baseDirectory: base },
    `A ${prof.ssh.user} user in the ${prof.runtime.deployGroup} group with its own key. Today CI deploys with the Lightsail default key, which is root-equivalent.`,
  );
  add(
    'prepare',
    'WRITE_SUDOERS',
    'target',
    { user: prof.ssh.user, commands: prof.sudoAllowlist, profileName: prof.name },
    `Lets ${prof.ssh.user} run only: ${prof.sudoAllowlist.join(', ') || 'nothing'}. Validated with visudo before it is installed.`,
    ['drift.sudo_not_allowlisted'],
  );
  add(
    'prepare',
    'WRITE_NGINX_SITE',
    'target',
    {
      domain: prof.instance.domain,
      baseDirectory: base,
      fpmSocket: prof.runtime.fpmSocket,
      uploadLimit,
      tls: 'self-signed-until-cutover',
      profileName: prof.name,
    },
    `Serves ${prof.instance.domain} from ${base}/current/public via $realpath_root (current changes on every deploy). Keeps today's ${uploadLimit} upload limit and 300 s timeout.`,
  );
  add(
    'prepare',
    'INSTALL_SCHEDULER',
    'target',
    { user: prof.scheduler.user, baseDirectory: base, phpExecutable: prof.runtime.phpExecutable },
    'Installs the schedule:run cron entry commented out. It is only enabled at cutover so the scheduler never runs on both servers.',
  );
  add(
    'prepare',
    'WRITE_LOGROTATE',
    'target',
    {
      baseDirectory: base,
      owner: prof.ssh.user,
      group: prof.runtime.deployGroup,
      profileName: prof.name,
    },
    'Weekly rotation of storage/logs, 8 kept.',
  );

  // ---------------------------------------------------------------- restore (G.5 order)
  add(
    'restore',
    'BACKUP_DATABASE',
    'source',
    { database: d.database.database ?? prof.database.name },
    `Consistent dump of ${d.database.database ?? 'the database'} (${d.database.appSchemaMb ?? '?'} MB, ${d.database.appTableCount ?? '?'} tables). Reads only.`,
    [],
    'restore.backup_database',
  );
  add(
    'restore',
    'BACKUP_FILES',
    'source',
    { baseDirectory: srcBase, exclude: ['storage/app/backups'] },
    `public/uploads (${d.app.sizes.uploads ?? '?'}) and storage/app, without storage/app/backups (${d.app.sizes.storageApp.backups ?? 'not migrated'}).`,
    [],
    'restore.backup_files',
  );
  add(
    'restore',
    'VERIFY_BACKUP',
    'source',
    {},
    'Checks SHA-256 sums and file counts and restores the dump into a scratch database.',
    [],
    'restore.verify_backup',
  );
  add(
    'restore',
    'TRANSFER_ARTIFACT',
    'target',
    {},
    'Streams the verified backups to the target; resumable, no plaintext copy kept on the Keelson worker.',
    [],
    'restore.transfer_artifact',
  );
  add(
    'restore',
    'TRANSFER_SECRET',
    'target',
    {
      kind: 'env',
      path: `${base}/.env`,
      mode: '640',
      owner: `${prof.ssh.user}:${prof.runtime.webUser}`,
      transform: 'env-target',
      transformOptions: {
        database: prof.database.name,
        appUser: prof.database.appUser,
        baseDirectory: base,
        sourceBaseDirectory: srcBase,
      },
    },
    `Builds the target .env in memory: APP_DEBUG=false, duplicate SESSION_* removed (first values kept), DB_* pointed at ${prof.database.appUser}. Values are never shown.`,
    ['drift.app_debug', 'drift.env_duplicate_keys', 'drift.env_bitnami_path'],
    'restore.transfer_env',
    'Write the target .env',
  );
  add(
    'restore',
    'RESTORE_DATABASE',
    'target',
    { database: prof.database.name },
    `Loads the verified dump into ${prof.database.name} on the target. Overwrites that database, so it needs its own approval.`,
    [],
    'restore.restore_database',
  );
  add(
    'restore',
    'RESTORE_RELEASE',
    'target',
    {
      baseDirectory: base,
      sourceRelease: d.app.currentRelease,
      owner: prof.ssh.user,
      group: prof.runtime.webUser,
    },
    `releases/1 from source release ${d.app.currentRelease ?? '?'} with public/uploads, .env and storage links, then current → releases/1. Never creates deployment-currently-running.`,
  );
  add(
    'restore',
    'APPLY_PERMISSIONS',
    'target',
    { baseDirectory: base, owner: prof.ssh.user, group: prof.runtime.webUser },
    `${prof.ssh.user}:${prof.runtime.webUser}, 2775 directories, 664 files, default ACLs and .env 640. The deploy hook only fixes an empty storage directory, so restored storage is fixed here.`,
    ['drift.chmod_777'],
  );
  add(
    'restore',
    'HEALTH_CHECK',
    'target',
    {
      domain: prof.instance.domain,
      phpExecutable: prof.runtime.phpExecutable,
      baseDirectory: base,
      webUser: prof.runtime.webUser,
      deployUser: prof.ssh.user,
    },
    'Services up, artisan about as www-data, HTTPS through --resolve to the target IP, database reachable, and the four deploy-hook prerequisites.',
    [],
    'restore.health_check',
  );

  // ---------------------------------------------------------------- rehearse
  if (prof.ci) {
    add(
      'rehearse',
      'SET_CI_TARGET',
      'target',
      {
        purpose: 'rehearsal',
        repo: prof.ci.repo,
        variablePrefix: prof.ci.hostVariable.replace(/_HOST$/, ''),
        knownHostsSecret: prof.ci.knownHostsSecret,
        sshKeySecret: prof.ci.sshKeySecret,
        deployUser: prof.ssh.user,
        baseDirectory: base,
        phpExecutable: prof.runtime.phpExecutable,
      },
      'Sets REHEARSAL_HOST, the deploy key and the known_hosts line for the rehearsal workflow. The normal deploy still goes to the old server.',
      ['drift.strict_host_key_checking'],
      'rehearse.set_ci_target',
    );
    for (const n of [1, 2]) {
      add(
        'rehearse',
        'DISPATCH_REHEARSAL',
        'target',
        {
          repo: prof.ci.repo,
          workflow: 'deploy-rehearsal.yml',
          attempt: n,
          baseDirectory: base,
          keepReleases: prof.layout.keepReleases,
          deployUser: prof.ssh.user,
          webUser: prof.runtime.webUser,
          database: prof.database.name,
          phpExecutable: prof.runtime.phpExecutable,
        },
        `Real CI deploy number ${n} to the target, then checks current → newest release, FPM reload, permissions and that .env points at the target database. Two passes unlock cutover.`,
        [],
        `rehearse.rehearsal_${n}`,
        `Rehearsal ${n}`,
      );
    }
  }

  // ---------------------------------------------------------------- cutover (G.9)
  const ci = prof.ci?.repo ?? null;
  add(
    'cutover',
    'FREEZE_DEPLOYS',
    'none',
    { repo: ci },
    'Pauses the deploy workflow so nothing ships during the switch.',
    [],
    'cutover.freeze',
  );
  add(
    'cutover',
    'MAINTENANCE_ON',
    'source',
    { baseDirectory: srcBase },
    'artisan down on the old server.',
    [],
    'cutover.maintenance_on_source',
  );
  add(
    'cutover',
    'DISABLE_SCHEDULER',
    'source',
    { user: d.app.owner ?? 'bitnami' },
    'The scheduler must never run on both servers.',
    [],
    'cutover.disable_scheduler_source',
  );
  add(
    'cutover',
    'BACKUP_DATABASE',
    'source',
    { database: d.database.database ?? prof.database.name },
    'Final dump taken while the app is in maintenance.',
    [],
    'cutover.backup_database',
    'Final database backup',
  );
  add(
    'cutover',
    'VERIFY_BACKUP',
    'source',
    {},
    'Verifies the final dump before it replaces the target database.',
    [],
    'cutover.verify_backup',
    'Verify the final backup',
  );
  add(
    'cutover',
    'RESTORE_DATABASE',
    'target',
    { database: prof.database.name },
    'Replaces the rehearsal data with the final dump.',
    [],
    'cutover.restore_database',
    'Restore the final dump',
  );
  add(
    'cutover',
    'FINAL_SYNC',
    'target',
    { exclude: ['storage/app/backups'] },
    'rsync of uploads and storage/app changed since the first copy.',
    [],
    'cutover.final_sync',
  );
  add(
    'cutover',
    'INSTALL_TLS',
    'target',
    { domain: prof.instance.domain, mode: 'transfer' },
    'Moves the current certificate in memory so HTTPS works the moment traffic arrives.',
    [],
    'cutover.install_tls',
  );
  add(
    'cutover',
    'ENABLE_SCHEDULER',
    'target',
    { user: prof.scheduler.user },
    'Turns the scheduler on, on the new server only.',
    [],
    'cutover.enable_scheduler_target',
  );
  add(
    'cutover',
    'MAINTENANCE_OFF',
    'target',
    { baseDirectory: base },
    'artisan up on the new server.',
    [],
    'cutover.maintenance_off_target',
  );
  add(
    'cutover',
    'MOVE_STATIC_IP',
    'none',
    { staticIpName: prof.instance.staticIpName ?? null, staticIp: prof.instance.staticIp ?? null },
    `Moves ${prof.instance.staticIp ?? 'the static IP'} from the old instance to the new one. DNS does not change.`,
    [],
    'cutover.move_static_ip',
  );
  add(
    'cutover',
    'SET_CI_TARGET',
    'target',
    {
      purpose: 'production',
      repo: ci ?? '',
      ...(prof.ci
        ? {
            variablePrefix: prof.ci.hostVariable.replace(/_HOST$/, ''),
            knownHostsSecret: prof.ci.knownHostsSecret,
            sshKeySecret: prof.ci.sshKeySecret,
          }
        : {}),
      deployUser: prof.ssh.user,
      baseDirectory: base,
      phpExecutable: prof.runtime.phpExecutable,
    },
    'Points the deploy job at the new server: host variable and the new known_hosts line (the host key changed even though the IP did not).',
    [],
    'cutover.set_ci_target',
  );
  add(
    'cutover',
    'UNFREEZE_DEPLOYS',
    'none',
    { repo: ci },
    'Re-enables deploys; one normal deploy is the final check.',
    [],
    'cutover.unfreeze',
  );
  add(
    'cutover',
    'INSTALL_TLS',
    'target',
    { domain: prof.instance.domain, mode: 'certbot' },
    'Issues a certificate with certbot --webroot and enables renewal.',
    [],
    'cutover.certbot',
    'Issue a certbot certificate',
  );

  // ---------------------------------------------------------------- monitor
  add(
    'monitor',
    'HEALTH_CHECK',
    'target',
    {
      domain: prof.instance.domain,
      phpExecutable: prof.runtime.phpExecutable,
      baseDirectory: base,
      webUser: prof.runtime.webUser,
      deployUser: prof.ssh.user,
    },
    'HTTP, error rate in the logs, PHP-FPM, disk and certificate expiry during the agreed window.',
    [],
    'monitor.health_check',
  );

  const reasons: PlanReasons = {
    targetPhp: choice.branch,
    phpReasons: choice.reasons,
    facts: [
      `Source: ${p.sourceName}, ${d.system.osPrettyName ?? 'unknown OS'}, PHP ${d.php.version ?? '?'}, ${d.database.engine ?? 'database'} ${d.database.version ?? ''}.`,
      `Target: ${p.targetName}, ${prof.osFamily}, PHP ${prof.runtime.phpVersion}, ${prof.database.engine} ${prof.database.version}, base ${base}.`,
      `Release layout: ${d.app.layout ?? 'unknown'} (${d.app.releases.length} releases, current ${d.app.currentRelease ?? '?'}).`,
    ],
  };
  return { steps, reasons };
}

export function approvalsNeeded(steps: PlanStep[]): { planWide: boolean; individual: PlanStep[] } {
  return {
    planWide: steps.some((s) => s.tier === 'additive'),
    individual: steps.filter((s) => s.tier === 'destructive' || s.tier === 'cutover'),
  };
}

export interface StepDiff {
  added: PlanStep[];
  removed: PlanStep[];
  changed: { before: PlanStep; after: PlanStep }[];
}

export function diffPlans(before: PlanStep[], after: PlanStep[]): StepDiff {
  const b = new Map(before.map((s) => [s.key, s]));
  const a = new Map(after.map((s) => [s.key, s]));
  return {
    added: after.filter((s) => !b.has(s.key)),
    removed: before.filter((s) => !a.has(s.key)),
    changed: after
      .filter((s) => b.has(s.key) && JSON.stringify(b.get(s.key)) !== JSON.stringify(s))
      .map((s) => ({ before: b.get(s.key)!, after: s })),
  };
}
