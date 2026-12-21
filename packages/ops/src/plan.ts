/**
 * Plan generator (Part F 3.4): source scan + target profile + kit → an ordered list of steps
 * with tiers, each with a plain-English "why" sourced from findings and scan facts. The order
 * follows Part G (provision, then restore in G.5 order, run two test deploys, go live per G.9, monitor).
 */
import { chooseTargetPhp } from '@tulia/analyzers';
import {
  type ApprovalGroup,
  approvalGroups,
  approvalKeyFor,
  type DiscoveryData,
  isApprovalGroup,
  operationMeta,
  type PlanReasons,
  type PlanSection,
  type PlanStep,
  type ServerProfileSpec,
} from '@tulia/shared';
import { phpPolicy } from './catalog/policy';

export interface PlanInput {
  sourceName: string;
  targetName: string;
  discovery: DiscoveryData;
  profile: ServerProfileSpec;
  /** False when the new server must be created first (CREATE_INSTANCE). */
  targetExists: boolean;
  /** Open finding rules on the old server, used to explain steps. */
  findingRules: string[];
  kit: 'laravel-release';
}

/** Below this much RAM the new server gets a 2 GB swap file (PROVISION_BASE). */
export const SWAP_IF_RAM_BELOW_MB = 8192;

/**
 * Whether the old server runs the Laravel scheduler: an active (not commented out) artisan
 * schedule:run or schedule:work in a user crontab, /etc/crontab or /etc/cron.d.
 */
export function sourceRunsScheduler(d: DiscoveryData): boolean {
  const re = /artisan\s+schedule:(run|work)/;
  const lines = [...Object.values(d.pipeline.crontabs).flat(), ...d.pipeline.cronD];
  return lines.some((l) => !l.trimStart().startsWith('#') && re.test(l));
}

export function generatePlan(p: PlanInput): { steps: PlanStep[]; reasons: PlanReasons } {
  const steps: PlanStep[] = [];
  const d = p.discovery;
  const prof = p.profile;
  const has = (rule: string) => p.findingRules.includes(rule);
  const add = (
    stage: PlanSection,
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
  // The scheduler is moved as it is: on only if the old server runs it. Turning it on for an app
  // whose scheduled jobs have not run for a long time is a change of its own, not part of the move.
  const schedulerOn = sourceRunsScheduler(d);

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
    { timezone: 'UTC', swapIfRamBelowMb: SWAP_IF_RAM_BELOW_MB },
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
    `The old server runs PHP ${d.php.version ?? 'unknown'}${has('php.end_of_life') ? ', which is end of life' : ''}. ${choice.reasons[0] ?? ''} Installed from ppa:ondrej/php and checked against the security floor.`,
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
    schedulerOn
      ? 'Installs the schedule:run cron entry commented out. It is only enabled at go-live so the scheduler never runs on both servers.'
      : 'Installs the schedule:run cron entry commented out. It stays off after go-live, as on the old server, where no schedule:run entry is active. Turn it on later with Enable the scheduler once its jobs have been checked.',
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

  // Optional IPsec tunnels (G.8), only when the profile lists them.
  for (const t of prof.tunnels) {
    add(
      'prepare',
      'CONFIGURE_IPSEC',
      'target',
      {
        name: t.name,
        peer: t.peer,
        identity: t.identity ?? prof.instance.staticIp ?? undefined,
        innerAddress: t.innerAddress.includes('/') ? t.innerAddress : `${t.innerAddress}/32`,
        remoteHosts: t.remoteHosts,
        pskSecret: t.pskSecret,
        hostMappings: t.hostMappings,
        enabled: t.enabled,
      },
      `strongSwan IKEv2 to ${t.peer} for ${t.remoteHosts.length} hosts, SNAT to ${t.innerAddress}, UDP 500/4500 open to the peer only. ${t.enabled ? 'Brought up once the static IP has moved.' : 'Configured but left down (the profile does not enable it).'}`,
      [],
      `prepare.ipsec_${t.name}`,
      `Configure the ${t.name} tunnel`,
    );
  }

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
    'Streams the verified backups to the new server; resumable, no plaintext copy kept on the Tulia worker.',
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
    `Builds the .env for the new server in memory: APP_DEBUG=false, duplicate SESSION_* removed (first values kept), DB_* pointed at ${prof.database.appUser}. Values are never shown.`,
    ['drift.app_debug', 'drift.env_duplicate_keys', 'drift.env_bitnami_path'],
    'restore.transfer_env',
    'Write the .env on the new server',
  );
  add(
    'restore',
    'RESTORE_DATABASE',
    'target',
    { database: prof.database.name },
    `Loads the verified dump into ${prof.database.name} on the new server. Overwrites that database, so it needs its own approval.`,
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
    "Services up, artisan about as www-data, HTTPS through --resolve to the new server's IP, database reachable, and the four deploy-hook prerequisites.",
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
      'Sets REHEARSAL_HOST, the deploy key and the known_hosts line for the test deploy workflow. The normal deploy still goes to the old server.',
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
          ...(prof.ci.branch ? { ref: prof.ci.branch } : {}),
          attempt: n,
          baseDirectory: base,
          keepReleases: prof.layout.keepReleases,
          deployUser: prof.ssh.user,
          webUser: prof.runtime.webUser,
          database: prof.database.name,
          phpExecutable: prof.runtime.phpExecutable,
        },
        `Real CI deploy number ${n} to the new server, then checks current → newest release, FPM reload, permissions and that .env points at the new server's database. Two passes unlock go-live.`,
        [],
        `rehearse.rehearsal_${n}`,
        `Test deploy ${n}`,
      );
    }
  }

  add(
    'rehearse',
    'COMPARE_SERVERS',
    'target',
    {
      domain: prof.instance.domain,
      baseDirectory: base,
      sourceBaseDirectory: srcBase,
      database: prof.database.name,
      sourceDatabase: d.database.database ?? prof.database.name,
    },
    'Requests the same pages on both servers (GET only; payment, callback and messaging routes are skipped) and compares responses, row counts, uploads and storage/app, and the .env key names. Values are never read. Differences above the thresholds block go-live until an approver accepts them.',
    [],
    'rehearse.compare_servers',
  );

  // ---------------------------------------------------------------- go-live (G.9)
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
    'CHECK_ROW_COUNTS',
    'source',
    { database: d.database.database ?? prof.database.name, mode: 'record' },
    'Counts the rows of every table while the old server is in maintenance, so the restored copy can be checked against it.',
    [],
    'cutover.count_rows_source',
    "Count the old server's rows",
  );
  add(
    'cutover',
    'VERIFY_BACKUP',
    'source',
    {},
    "Verifies the final dump before it replaces the new server's database.",
    [],
    'cutover.verify_backup',
    'Verify the final backup',
  );
  add(
    'cutover',
    'TRANSFER_ARTIFACT',
    'target',
    { kinds: ['database'] },
    'Streams the final dump to the new server, with a checksum.',
    [],
    'cutover.transfer',
    'Transfer the final backup',
  );
  add(
    'cutover',
    'RESTORE_DATABASE',
    'target',
    { database: prof.database.name },
    'Replaces the test deploy data with the final dump.',
    [],
    'cutover.restore_database',
    'Restore the final dump',
  );
  add(
    'cutover',
    'CHECK_ROW_COUNTS',
    'target',
    {
      database: prof.database.name,
      envFile: `${base}/.env`,
      mode: 'compare',
    },
    'Stops go-live before the static IP moves if any table is missing or has a different number of rows than on the old server.',
    [],
    'cutover.compare_rows',
    'Compare the restored database',
  );
  add(
    'cutover',
    'FINAL_SYNC',
    'target',
    {
      baseDirectory: base,
      sourceBaseDirectory: srcBase,
      owner: prof.ssh.user,
      group: prof.runtime.webUser,
    },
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
    'CHECK_NEW_WRITES',
    'target',
    { database: prof.database.name, baseDirectory: base, mode: 'record' },
    'Fingerprints every table before the new server goes live, so a rollback can tell whether the app wrote anything new.',
    [],
    'cutover.record_writes',
    'Record the database fingerprint',
  );
  if (schedulerOn) {
    add(
      'cutover',
      'ENABLE_SCHEDULER',
      'target',
      { user: prof.scheduler.user },
      'Turns the scheduler on, on the new server only.',
      [],
      'cutover.enable_scheduler_target',
    );
  }
  add(
    'cutover',
    'MAINTENANCE_OFF',
    'target',
    { baseDirectory: base, phpExecutable: prof.runtime.phpExecutable },
    'artisan up on the new server.',
    [],
    'cutover.maintenance_off_target',
  );
  add(
    'cutover',
    'HEALTH_CHECK',
    'target',
    {
      domain: prof.instance.domain,
      phpExecutable: prof.runtime.phpExecutable,
      baseDirectory: base,
      webUser: prof.runtime.webUser,
      deployUser: prof.ssh.user,
    },
    'Last check before traffic arrives: services, artisan about, the app reaching its database and HTTPS answering on the new server. Go-live stops here, with the static IP still on the old server, if anything fails.',
    [],
    'cutover.health_check_target',
    'Check the new server before the IP moves',
  );
  add(
    'cutover',
    'MOVE_STATIC_IP',
    'none',
    {
      staticIpName: prof.instance.staticIpName ?? null,
      staticIp: prof.instance.staticIp ?? null,
      to: 'target',
    },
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
      scope: 'monitor',
    },
    'HTTP, error rate in the logs, PHP-FPM, disk and certificate expiry during the agreed window.',
    [],
    'monitor.health_check',
    'Post-cutover checks',
  );
  for (const t of prof.tunnels) {
    add(
      'monitor',
      'CHECK_IPSEC',
      'target',
      {
        name: t.name,
        remoteHosts: t.remoteHosts,
        hostMappings: t.hostMappings,
        enabled: t.enabled,
      },
      'The tunnel is established from the static IP, names resolve and the partner hosts answer.',
      [],
      `monitor.ipsec_${t.name}`,
      `Check the ${t.name} tunnel`,
    );
  }

  // ---------------------------------------------------------------- rollback (G.9, only if needed)
  // Approved with the plan so it can start at once. The scheduler is disabled on the new server
  // before it is enabled on the old one.
  const srcUser = d.app.owner ?? 'bitnami';
  add(
    'rollback',
    'FREEZE_DEPLOYS',
    'none',
    { repo: ci },
    'Stops deploys while traffic moves back.',
    [],
    'rollback.freeze',
  );
  add(
    'rollback',
    'MAINTENANCE_ON',
    'target',
    { baseDirectory: base, phpExecutable: prof.runtime.phpExecutable },
    'artisan down on the new server.',
    [],
    'rollback.maintenance_on_target',
  );
  add(
    'rollback',
    'DISABLE_SCHEDULER',
    'target',
    { user: prof.scheduler.user },
    'The scheduler must never run on both servers.',
    [],
    'rollback.disable_scheduler_target',
  );
  add(
    'rollback',
    'CHECK_NEW_WRITES',
    'target',
    { database: prof.database.name, baseDirectory: base, mode: 'compare' },
    'Records whether the app wrote to the new database after go-live. If it did, reconcile that data before declaring the rollback done.',
    [],
    'rollback.check_new_writes',
  );
  add(
    'rollback',
    'MOVE_STATIC_IP',
    'none',
    {
      staticIpName: prof.instance.staticIpName ?? null,
      staticIp: prof.instance.staticIp ?? null,
      to: 'source',
    },
    `Moves ${prof.instance.staticIp ?? 'the static IP'} back to the old instance.`,
    [],
    'rollback.move_static_ip',
    'Move the static IP back',
  );
  if (schedulerOn) {
    add(
      'rollback',
      'ENABLE_SCHEDULER',
      'source',
      { user: srcUser },
      'Turns the scheduler back on, on the old server only.',
      [],
      'rollback.enable_scheduler_source',
    );
  }
  add(
    'rollback',
    'MAINTENANCE_OFF',
    'source',
    { baseDirectory: srcBase },
    'artisan up on the old server.',
    [],
    'rollback.maintenance_off_source',
  );
  if (prof.ci) {
    add(
      'rollback',
      'SET_CI_TARGET',
      'source',
      {
        purpose: 'rollback',
        repo: prof.ci.repo,
        variablePrefix: prof.ci.hostVariable.replace(/_HOST$/, ''),
        knownHostsSecret: prof.ci.knownHostsSecret,
        sshKeySecret: prof.ci.sshKeySecret,
        deployUser: srcUser,
        baseDirectory: srcBase,
        phpExecutable: 'php',
      },
      'Restores the previous deploy variables and the old known_hosts line.',
      [],
      'rollback.set_ci_target',
    );
  }
  add(
    'rollback',
    'UNFREEZE_DEPLOYS',
    'none',
    { repo: ci },
    'Deploys go to the old server again.',
    [],
    'rollback.unfreeze',
  );
  add(
    'rollback',
    'HEALTH_CHECK',
    'source',
    {
      domain: prof.instance.domain,
      phpExecutable: 'php',
      baseDirectory: srcBase,
      webUser: d.app.webUser ?? 'daemon',
      deployUser: srcUser,
      scope: 'site',
    },
    'Nginx, PHP-FPM and the site answer on the old server.',
    [],
    'rollback.verify',
    'Verify the old server',
  );

  const reasons: PlanReasons = {
    targetPhp: choice.branch,
    phpReasons: choice.reasons,
    facts: [
      `Source: ${p.sourceName}, ${d.system.osPrettyName ?? 'unknown OS'}, PHP ${d.php.version ?? '?'}, ${d.database.engine ?? 'database'} ${d.database.version ?? ''}.`,
      `Target: ${p.targetName}, ${prof.osFamily}, PHP ${prof.runtime.phpVersion}, ${prof.database.engine} ${prof.database.version}, base ${base}.`,
      `Release layout: ${d.app.layout ?? 'unknown'} (${d.app.releases.length} releases, current ${d.app.currentRelease ?? '?'}).`,
      schedulerOn
        ? 'Scheduler: runs on the old server; moves to the new server at go-live.'
        : 'Scheduler: off on the old server (no active schedule:run); stays off on the new server.',
    ],
  };
  return { steps, reasons };
}

/**
 * What a plan needs approved: one plan-wide approval for additive steps, one approval for each
 * destructive step, and one per group (go-live, rollback) for their cutover-tier steps (ADR 0011).
 */
export function approvalsNeeded(steps: PlanStep[]): { planWide: boolean; individual: PlanStep[] } {
  const individual: PlanStep[] = [];
  for (const s of steps) {
    if (s.tier !== 'destructive' && s.tier !== 'cutover') continue;
    const key = approvalKeyFor(s.key, s.tier);
    if (key === s.key) individual.push(s);
    else if (!individual.some((x) => x.key === key)) {
      individual.push(groupStep(steps, key as ApprovalGroup));
    }
  }
  return { planWide: steps.some((s) => s.tier === 'additive'), individual };
}

/** The steps one group approval covers. */
export function groupMembers(steps: PlanStep[], group: ApprovalGroup): PlanStep[] {
  return steps.filter((s) => approvalKeyFor(s.key, s.tier) === group);
}

function groupStep(steps: PlanStep[], group: ApprovalGroup): PlanStep {
  const g = approvalGroups[group];
  const members = groupMembers(steps, group);
  return {
    key: group,
    stage: group,
    operationId: group === 'cutover' ? 'CUTOVER' : 'ROLLBACK',
    title: g.title,
    tier: 'cutover',
    server: g.server,
    input: {},
    why: `One approval covers these ${members.length} steps: ${members.map((m) => m.title).join('; ')}.`,
    resolves: [],
  };
}

/** The plan step (or group) an approval with this key refers to. */
export function approvalStep(steps: PlanStep[], key: string | null): PlanStep | null {
  if (!key) return null;
  if (isApprovalGroup(key)) return groupStep(steps, key);
  return steps.find((s) => s.key === key) ?? null;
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
