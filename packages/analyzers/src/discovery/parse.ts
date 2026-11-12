/**
 * Parses keelson-discover output (from the DISCOVER_* operations or an uploaded report) into
 * `DiscoveryData`. Tolerant by design: missing sections leave fields null or empty. A final
 * redaction pass is applied by the caller before storage.
 */
import type { DiscoveryData, EnvKey, Hook } from '@keelson/shared';
import { block, commandBlocks, num, splitSections, sqlTables } from './sections';

function emptyDiscovery(): DiscoveryData {
  return {
    schemaVersion: 1,
    collectedAt: null,
    sections: [],
    runInfo: {},
    system: {
      osId: null,
      osVersion: null,
      osPrettyName: null,
      kernel: null,
      cpuCount: null,
      memoryTotal: null,
      memoryMb: null,
      disks: [],
      timezone: null,
      metadata: {},
      isBitnami: false,
      bitnamiComponents: null,
    },
    php: {
      version: null,
      binary: null,
      modules: [],
      ini: {},
      installedVersions: [],
      fpm: { processes: [], pools: [], user: null, socket: null },
    },
    web: {
      server: null,
      version: null,
      serverNames: [],
      roots: [],
      fastcgiPass: [],
      clientMaxBodySize: null,
      fastcgiReadTimeout: null,
      usesRealpathRoot: false,
      certificates: [],
    },
    database: {
      connection: null,
      host: null,
      port: null,
      database: null,
      engine: null,
      version: null,
      serverCollation: null,
      schemas: [],
      appSchemaMb: null,
      appTableCount: null,
      tableCollations: {},
      largestTables: [],
      routines: null,
      triggers: null,
      events: null,
      views: null,
      grantsFor: null,
      appUserIsRoot: null,
      pendingJobs: null,
      failedJobs: null,
    },
    app: {
      baseDirectory: null,
      current: null,
      currentRelease: null,
      releases: [],
      releaseNaming: null,
      layout: null,
      hasSharedDir: false,
      envFile: null,
      envInBase: false,
      storageInBase: false,
      lockPresent: false,
      owner: null,
      webUser: null,
      strayFiles: [],
      env: [],
      duplicateEnvKeys: [],
      laravelVersion: null,
      about: {},
      config: {},
      schedule: [],
      filesystemsDirPerms: { local: null, public: null },
      composer: {
        require: {},
        requireDev: {},
        platformPhp: null,
        packages: {},
        phpRequirements: [],
        extRequirements: {},
      },
      sizes: { base: null, uploads: null, uploadsFiles: null, storage: null, storageApp: {} },
      permissions: [],
      acls: false,
    },
    pipeline: {
      hooks: [],
      workflows: [],
      driftHits: [],
      crontabs: {},
      cronD: [],
      supervisorPrograms: [],
      sudoers: [],
      timers: [],
      runningServices: [],
    },
    users: { ids: [], groups: [], sudoRules: [] },
    security: {
      sshd: {},
      hostKeys: [],
      authorizedKeys: [],
      listening: [],
      ufw: null,
      fail2ban: null,
      unattendedUpgrades: null,
      pendingUpgrades: null,
    },
    otherApps: [],
  };
}

const lines = (s: string | undefined) =>
  (s ?? '')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '');

function parseRunInfo(d: DiscoveryData, body: string) {
  for (const l of lines(body)) {
    const m = /^([a-zA-Z_. ()]+?):\s+(.*)$/.exec(l);
    if (m) d.runInfo[m[1]!.trim()] = m[2]!.trim();
  }
  const utc = d.runInfo['date (UTC)'];
  if (utc) {
    const t = Date.parse(utc.replace(/ UTC /, ' ').replace(/^\w+ /, ''));
    d.collectedAt = Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  d.app.baseDirectory = d.runInfo.base_directory ?? null;
  const cur = d.runInfo.current?.split(' -> ');
  d.app.current = cur?.[1]?.trim() || null;
  d.app.envFile = d.runInfo['.env file used'] ?? null;
  d.app.owner =
    d.runInfo['app owner'] && d.runInfo['app owner'] !== 'unknown' ? d.runInfo['app owner'] : null;
  d.app.webUser =
    d.runInfo['web user'] && d.runInfo['web user'] !== 'NOT DETECTED'
      ? d.runInfo['web user']
      : null;
  d.php.binary =
    d.runInfo['php binary'] && d.runInfo['php binary'] !== 'NOT FOUND'
      ? d.runInfo['php binary']
      : null;
}

function parseSystem(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  const os = block(b, /os-release/) ?? '';
  const kv = Object.fromEntries(
    lines(os)
      .map((l) => l.split('='))
      .filter((p) => p.length >= 2)
      .map(([k, ...v]) => [k!, v.join('=').replace(/^"|"$/g, '')]),
  );
  d.system.osId = kv.ID ?? null;
  d.system.osVersion = kv.VERSION_ID ?? null;
  d.system.osPrettyName = kv.PRETTY_NAME ?? null;
  d.system.kernel = lines(block(b, /^uname/))[0] ?? null;
  const mem = lines(block(b, /nproc/));
  d.system.cpuCount = num(mem[0]);
  const memLine = mem.find((l) => l.startsWith('Mem:'));
  if (memLine) {
    d.system.memoryTotal = memLine.split(/\s+/)[1] ?? null;
    const m = /^([\d.]+)([KMGT]i?)/.exec(d.system.memoryTotal ?? '');
    if (m)
      d.system.memoryMb = Math.round(
        Number(m[1]) *
          ({ K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024 } as Record<string, number>)[m[2]![0]!]!,
      );
  }
  for (const l of lines(block(b, /^df /)).slice(1)) {
    const p = l.split(/\s+/);
    if (p.length >= 7)
      d.system.disks.push({
        filesystem: p[0]!,
        type: p[1]!,
        size: p[2]!,
        used: p[3]!,
        available: p[4]!,
        usePercent: p[5]!,
        mount: p.slice(6).join(' '),
      });
  }
  d.system.timezone =
    lines(block(b, /timedatectl/))
      .find((l) => /Time zone|\//.test(l))
      ?.replace(/^\s*Time zone:\s*/, '') ?? null;
}

function parseMetadata(d: DiscoveryData, body: string) {
  for (const l of lines(body)) {
    const m = /^([a-z0-9/-]+)\s{2,}(.*)$/.exec(l);
    if (m) d.system.metadata[m[1]!] = m[2]!;
  }
}

function parseBitnami(d: DiscoveryData, body: string) {
  d.system.isBitnami = !/No \/opt\/bitnami directory/.test(body) && /\/opt\/bitnami/.test(body);
  const b = commandBlocks(body);
  d.system.bitnamiComponents = lines(block(b, /bitnami_components|properties\.ini/))[0] ?? null;
}

function parsePhp(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  const v = /PHP (\d+\.\d+\.\d+)/.exec(block(b, / -v$/) ?? '');
  d.php.version = v?.[1] ?? null;
  const mods = block(b, / -m$/) ?? '';
  d.php.modules = lines(mods)
    .filter((l) => !l.startsWith('[') && !l.startsWith('('))
    .map((l) => l.trim());
  for (const l of lines(block(b, / -r /))) {
    const m = /^(\S+)\s+(.*)$/.exec(l.trim());
    if (m) d.php.ini[m[1]!] = m[2]!.replace(/^'(.*)'$/, '$1');
  }
  const ls = block(b, /ls -la \/usr\/bin\/php/) ?? '';
  d.php.installedVersions = [
    ...new Set(
      lines(ls)
        .filter((l) => /^\d+\.\d+$/.test(l.trim()))
        .map((l) => l.trim()),
    ),
  ];
  for (const m of ls.matchAll(/php(\d+\.\d+)\b/g))
    if (!d.php.installedVersions.includes(m[1]!)) d.php.installedVersions.push(m[1]!);
  d.php.installedVersions.sort();
}

function parseFpm(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  for (const l of lines(block(b, /php-fpm'?$|\[p\]hp-fpm/))) {
    const p = l.trim().split(/\s+/);
    if (p.length >= 5)
      d.php.fpm.processes.push({ user: p[0]!, group: p[1]!, command: p.slice(4).join(' ') });
  }
  const worker = d.php.fpm.processes.find((p) => p.user !== 'root');
  d.php.fpm.user = worker?.user ?? null;
  let pool: { file: string; settings: Record<string, string> } | null = null;
  for (const l of lines(block(b, /for f in/))) {
    if (l.startsWith('--- ')) {
      pool = { file: l.slice(4).trim(), settings: {} };
      d.php.fpm.pools.push(pool);
      continue;
    }
    const m = /^\s*([\w.[\]]+)\s*=\s*(.*)$/.exec(l);
    if (m && pool) pool.settings[m[1]!] = m[2]!.trim();
  }
  d.php.fpm.user ??=
    d.php.fpm.pools.map((p) => p.settings.user).find((u) => u && u !== 'root') ?? null;
  d.php.fpm.socket =
    d.php.fpm.pools.map((p) => p.settings.listen).find((x) => x?.startsWith('/')) ?? null;
}

function parseWeb(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  const v = /nginx version: nginx\/([\d.]+)/.exec(body);
  if (v) {
    d.web.server = 'nginx';
    d.web.version = v[1]!;
  } else if (/apache2|httpd/.test(block(b, /apache2/) ?? '')) {
    d.web.server = 'apache';
  }
  const conf = block(b, / -T /) ?? '';
  const collect = (re: RegExp) => [...new Set([...conf.matchAll(re)].map((m) => m[1]!.trim()))];
  d.web.serverNames = collect(/^\s*server_name\s+([^;]+);/gm);
  d.web.roots = collect(/^\s*root\s+([^;]+);/gm);
  d.web.fastcgiPass = collect(/^\s*fastcgi_pass\s+([^;]+);/gm);
  d.web.clientMaxBodySize = collect(/^\s*client_max_body_size\s+([^;]+);/gm)[0] ?? null;
  d.web.fastcgiReadTimeout = collect(/^\s*fastcgi_read_timeout\s+([^;]+);/gm)[0] ?? null;
  d.web.usesRealpathRoot = /\$realpath_root/.test(conf);
}

function parseCerts(d: DiscoveryData, body: string) {
  let cur: DiscoveryData['web']['certificates'][number] | null = null;
  for (const l of lines(body)) {
    if (l.startsWith('--- ')) {
      cur = {
        path: l.slice(4).split(' -> ')[0]!.trim(),
        subject: null,
        issuer: null,
        notAfter: null,
        sans: null,
      };
      d.web.certificates.push(cur);
    } else if (cur) {
      if (l.startsWith('subject=')) cur.subject = l.slice(8).trim();
      else if (l.startsWith('issuer=')) cur.issuer = l.slice(7).trim();
      else if (l.startsWith('notAfter=')) cur.notAfter = l.slice(9).trim();
      else if (/DNS:/.test(l)) cur.sans = l.trim();
    }
  }
}

function parseDatabase(d: DiscoveryData, body: string) {
  const first = lines(body)[0] ?? '';
  const kv = Object.fromEntries([...first.matchAll(/(\w+)=(\S*)/g)].map((m) => [m[1]!, m[2]!]));
  d.database.connection = kv.DB_CONNECTION || null;
  d.database.host = kv.DB_HOST || null;
  d.database.port = kv.DB_PORT || null;
  d.database.database = kv.DB_DATABASE || null;
  const tables = sqlTables(body);
  const server = tables.get('server')?.[0];
  if (server) {
    d.database.version = server.version ?? null;
    d.database.engine = /mariadb/i.test(server.version ?? '') ? 'mariadb' : 'mysql';
    d.database.serverCollation = server.collation ?? null;
  } else if (/mariadbd|mysqld/.test(body)) {
    d.database.engine = /mariadb/.test(body) ? 'mariadb' : 'mysql';
  }
  d.database.schemas = (tables.get('schemas and sizes (MB)') ?? []).map((r) => ({
    name: r.table_schema ?? '',
    tables: num(r.tables) ?? 0,
    mb: num(r.mb) ?? 0,
  }));
  const app = d.database.schemas.find((s) => s.name === d.database.database);
  d.database.appSchemaMb = app?.mb ?? null;
  d.database.appTableCount = app?.tables ?? null;
  for (const [k, v] of tables) {
    if (k.startsWith('table collations'))
      for (const r of v) d.database.tableCollations[r.table_collation ?? ''] = num(r.n) ?? 0;
  }
  d.database.largestTables = (tables.get('largest tables') ?? []).map((r) => ({
    name: r.table_name ?? '',
    rows: num(r.table_rows) ?? 0,
    mb: num(r.mb) ?? 0,
  }));
  const rtev = tables.get('routines / triggers / events / views')?.[0];
  if (rtev) {
    d.database.routines = num(rtev.routines);
    d.database.triggers = num(rtev.triggers);
    d.database.events = num(rtev.events);
    d.database.views = num(rtev.views);
  }
  const grants = tables.get('app user grants') ?? [];
  const grantsKey = grants.length ? Object.keys(grants[0]!)[0] : undefined;
  const m = grantsKey ? /Grants for (\S+?)@(\S+)/.exec(grantsKey) : null;
  if (m) {
    d.database.grantsFor = `${m[1]}@${m[2]}`;
    d.database.appUserIsRoot = m[1] === 'root';
  }
  const q = tables.get('queue backlog (if database queue)')?.[0];
  if (q) {
    d.database.pendingJobs = num(q.pending_jobs);
    d.database.failedJobs = num(q.failed_jobs);
  }
}

function parseLayout(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  const base = d.app.baseDirectory;
  const baseLs = (base && block(b, new RegExp(`^ls -la "${escapeRe(base)}"$`))) || '';
  const names = lines(baseLs)
    .map((l) => l.split(/\s+/).slice(8).join(' '))
    .filter((n) => n && n !== '.' && n !== '..');
  d.app.hasSharedDir = names.includes('shared');
  d.app.envInBase = names.includes('.env');
  d.app.storageInBase = names.includes('storage');
  d.app.strayFiles = names
    .filter((n) => /^\.env.+/.test(n) || /temp|backup/i.test(n))
    .map((n) => n.split(' -> ')[0]!);
  const rel = block(b, /\/releases" 2>\/dev\/null$/) ?? '';
  d.app.releases = lines(rel)
    .filter((l) => l.startsWith('d'))
    .map((l) => l.split(/\s+/).slice(8).join(' '))
    .filter((n) => n && n !== '.' && n !== '..')
    .sort((a, b) => (Number(a) || 0) - (Number(b) || 0));
  d.app.layout = d.app.releases.length > 0 ? 'releases' : base ? 'single' : null;
  d.app.releaseNaming =
    d.app.releases.length === 0
      ? null
      : d.app.releases.every((r) => /^\d{1,7}$/.test(r))
        ? 'numeric'
        : d.app.releases.every((r) => /^\d{8,14}$/.test(r))
          ? 'timestamp'
          : 'other';
  const link = lines(block(b, /^readlink/));
  if (link[1]) d.app.current = link[1];
  d.app.currentRelease = d.app.current?.split('/').pop() ?? null;
  d.app.lockPresent = /lock directory deployment-currently-running EXISTS/.test(body);
}

function parseSizes(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  d.app.sizes.base = lines(block(b, /^du -sh "[^"]+" 2>\/dev\/null$/))[0]?.split(/\s+/)[0] ?? null;
  const up = lines(block(b, /public\/uploads" 2>\/dev\/null; find/));
  d.app.sizes.uploads = up[0]?.split(/\s+/)[0] ?? null;
  d.app.sizes.uploadsFiles = num(up[1]);
  for (const l of lines(block(b, /\/app\/\*/))) {
    const [size, path] = l.split(/\s+/);
    if (size && path) d.app.sizes.storageApp[path.split('/').pop()!] = size;
  }
  const st = lines(block(b, /^du -sh "[^"]+\/storage" "/));
  d.app.sizes.storage = st[0]?.split(/\s+/)[0] ?? null;
}

function parsePermissions(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  for (const l of lines(block(b, /^stat -c/))) {
    const m = /^(\S+):(\S+) (\d+) (.+)$/.exec(l);
    if (m) d.app.permissions.push({ owner: m[1]!, group: m[2]!, mode: m[3]!, path: m[4]! });
  }
  d.app.acls = /default:group:|group:\w+:rw/.test(block(b, /^getfacl/) ?? '');
}

const ENV_ALLOW = /^(APP_NAME|APP_ENV|APP_DEBUG|APP_URL)$/;

function parseEnv(d: DiscoveryData, body: string) {
  const seen = new Map<string, number>();
  let n = 0;
  for (const raw of body.split('\n')) {
    if (/^\s+\^ DRIFT: (\w+) references \/opt\/bitnami/.test(raw)) {
      const key = /DRIFT: (\w+)/.exec(raw)![1]!;
      const last = [...d.app.env].reverse().find((e) => e.key === key);
      if (last) last.referencesBitnami = true;
      continue;
    }
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(raw);
    if (!m) continue;
    n += 1;
    const key = m[1]!;
    const val = m[2]!;
    const hidden = val === '<hidden>' || val === '[REDACTED]' || val.includes('[REDACTED]');
    const empty = val === '<empty>';
    const entry: EnvKey = {
      key,
      hidden,
      empty,
      line: n,
      referencesBitnami: val.includes('/opt/bitnami'),
    };
    if (!hidden && !empty) entry.value = val;
    else if (ENV_ALLOW.test(key) && !hidden) entry.value = val;
    d.app.env.push(entry);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  d.app.duplicateEnvKeys = [...seen].filter(([, c]) => c > 1).map(([k]) => k);
}

function parseLaravel(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  d.app.laravelVersion = /Laravel Framework (\d+\.\d+\.\d+)/.exec(body)?.[1] ?? null;
  for (const l of lines(block(b, /artisan about$/))) {
    const m = /^\s*(.+?)\s\.{3,}\s(.+)$/.exec(l);
    if (m) d.app.about[m[1]!.trim()] = m[2]!.trim();
  }
  for (const l of lines(block(b, /artisan tinker/))) {
    const m = /^(\S[\w. ]*?)\s{2,}(.+)$/.exec(l);
    if (!m) continue;
    let v = m[2]!.trim();
    try {
      const parsed = JSON.parse(v);
      v = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    } catch {
      /* keep raw */
    }
    d.app.config[m[1]!.trim()] = v;
  }
  d.app.filesystemsDirPerms = {
    local: d.app.config['filesystems local dir perm'] ?? null,
    public: d.app.config['filesystems public dir perm'] ?? null,
  };
  d.app.schedule = lines(block(b, /schedule:list$/)).map((l) =>
    l.trim().replace(/\s*\.{3,}.*$/, ''),
  );
}

function parseComposerJson(d: DiscoveryData, body: string) {
  let section: 'require' | 'require-dev' | null = null;
  for (const l of lines(body)) {
    if (l === '[require]') section = 'require';
    else if (l === '[require-dev]') section = 'require-dev';
    else if (l.startsWith('[config.platform]')) {
      section = null;
      try {
        const p = JSON.parse(l.slice('[config.platform]'.length).trim());
        d.app.composer.platformPhp = p?.php ?? null;
      } catch {
        /* ignore */
      }
    } else if (l.startsWith('[')) section = null;
    else if (section) {
      const m = /^\s+(\S+): (.+)$/.exec(l);
      if (m)
        (section === 'require' ? d.app.composer.require : d.app.composer.requireDev)[m[1]!] =
          m[2]!.trim();
    }
  }
}

function parseComposerLock(d: DiscoveryData, body: string) {
  let section: 'packages' | 'reqs' | null = null;
  for (const l of lines(body)) {
    if (l === '[packages]') section = 'packages';
    else if (l.startsWith('[php / ext requirements')) section = 'reqs';
    else if (l.startsWith('[')) section = null;
    else if (section === 'packages') {
      const m = /^\s+(\S+) (\S+)$/.exec(l);
      if (m) d.app.composer.packages[m[1]!] = m[2]!;
    } else if (section === 'reqs') {
      const m = /^\s+(\S+) <- (.+)$/.exec(l);
      if (!m) continue;
      const who = [...m[2]!.matchAll(/([\w.-]+\/[\w.-]+) \(([^)]*)\)/g)].map((x) => ({
        package: x[1]!,
        constraint: x[2]!,
      }));
      if (m[1] === 'php') d.app.composer.phpRequirements.push(...who);
      else d.app.composer.extRequirements[m[1]!] = who.map((w) => w.package);
    }
  }
}

function parseHookBlocks(body: string): { hooks: Hook[]; rest: string } {
  const hooks: Hook[] = [];
  let cur: Hook | null = null;
  const rest: string[] = [];
  for (const l of body.split('\n')) {
    const m = /^----- (\S+)\s+sha256=([0-9a-f]+)$/.exec(l);
    if (m) {
      cur = { path: m[1]!, name: m[1]!.split('/').pop()!, sha256Prefix: m[2]!, content: '' };
      hooks.push(cur);
      continue;
    }
    if (l.startsWith('----- ')) {
      cur = null;
      rest.push(l);
      continue;
    }
    if (cur) cur.content += `${l}\n`;
    else rest.push(l);
  }
  for (const h of hooks) h.content = `${h.content.replace(/\n+$/, '')}\n`;
  return { hooks, rest: rest.join('\n') };
}

function parsePipeline(d: DiscoveryData, s8: string | undefined, s8b: string | undefined) {
  if (s8) {
    const { hooks, rest } = parseHookBlocks(s8);
    d.pipeline.hooks = hooks;
    const drift = rest.split('----- DRIFT SCAN')[1] ?? '';
    d.pipeline.driftHits = lines(drift).filter((l) => !l.startsWith('('));
  }
  if (s8b) d.pipeline.workflows = parseHookBlocks(s8b).hooks;
}

function parseBackground(d: DiscoveryData, body: string) {
  let user: string | null = null;
  for (const l of body.split('\n')) {
    const m = /^--- crontab for (\S+)$/.exec(l);
    if (m) {
      user = m[1]!;
      d.pipeline.crontabs[user] = [];
      continue;
    }
    if (l.startsWith('$ ') || l.startsWith('--- ')) user = null;
    if (user && l.trim() && !l.startsWith('#') && !/^no crontab for/.test(l))
      d.pipeline.crontabs[user]!.push(l.trim());
  }
  const b = commandBlocks(body);
  const cronD = block(b, /cat \/etc\/crontab/) ?? '';
  d.pipeline.cronD = lines(cronD).filter((l) => /^[*\d@]/.test(l.trim()) && !l.startsWith('-'));
  d.pipeline.supervisorPrograms = [
    ...(block(b, /supervisor/) ?? '').matchAll(/^\[program:([^\]]+)\]/gm),
  ].map((m) => m[1]!);
  d.pipeline.timers = lines(block(b, /list-timers/))
    .slice(1)
    .filter((l) => /\.timer/.test(l))
    .map((l) => /(\S+\.timer)/.exec(l)![1]!);
  d.pipeline.runningServices = lines(block(b, /list-units --type=service/))
    .map((l) => /^\s*(\S+\.service)/.exec(l)?.[1])
    .filter((x): x is string => Boolean(x));
}

function parseUsers(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  d.users.ids = lines(b.get('') ?? '').filter((l) => l.startsWith('uid='));
  d.users.groups = lines(block(b, /^getent group/));
  d.users.sudoRules = lines(block(b, /^sudo -l/))
    .filter((l) => /^\s+\(/.test(l))
    .map((l) => l.trim());
  d.pipeline.sudoers = lines(block(b, /sudoers\.d/))
    .map((l) => l.split(/\s+/).slice(8).join(' '))
    .filter((n) => n && n !== '.' && n !== '..');
}

function parseSecurity(d: DiscoveryData, body: string) {
  const b = commandBlocks(body);
  for (const l of lines(block(b, /^sshd -T/))) {
    const [k, ...v] = l.trim().split(/\s+/);
    if (k) d.security.sshd[k] = v.join(' ');
  }
  for (const l of lines(block(b, /ssh_host_\*_key\.pub/))) {
    const m = /^(\d+) (SHA256:\S+) .*\((\w+)\)$/.exec(l.trim());
    if (m) d.security.hostKeys.push({ bits: m[1]!, fingerprint: m[2]!, type: m[3]! });
  }
  let file: { file: string; fingerprints: string[] } | null = null;
  for (const l of lines(block(b, /authorized_keys/))) {
    if (l.startsWith('--- ')) {
      file = { file: l.slice(4).trim(), fingerprints: [] };
      d.security.authorizedKeys.push(file);
    } else if (file) {
      const fp = /(SHA256:\S+)/.exec(l)?.[1];
      if (fp) file.fingerprints.push(fp);
    }
  }
  for (const l of lines(block(b, /^ss -tlnp/)).slice(1)) {
    const p = l.trim().split(/\s+/);
    if (p.length >= 5)
      d.security.listening.push({
        address: p[3]!,
        process: /users:\(\("([^"]+)"/.exec(l)?.[1] ?? '',
      });
  }
  const ufw = block(b, /ufw status/);
  d.security.ufw = ufw ? (lines(ufw)[0] ?? null) : null;
  const sec = block(b, /fail2ban/) ?? '';
  d.security.fail2ban = lines(sec)[0] ?? null;
  d.security.unattendedUpgrades = sec ? /^ii\s+unattended-upgrades/m.test(sec) : null;
  d.security.pendingUpgrades = num(
    /pending package upgrades: (\d+)/.exec(block(b, /apt-get -s upgrade/) ?? '')?.[1],
  );
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Parses one or more concatenated keelson-discover outputs. */
export function parseDiscoveryReport(report: string): DiscoveryData {
  const d = emptyDiscovery();
  const s = splitSections(report);
  d.sections = [...s.keys()];
  const body = (id: string) => s.get(id)?.body;
  if (body('0')) parseRunInfo(d, body('0')!);
  if (body('1')) parseSystem(d, body('1')!);
  if (body('1b')) parseMetadata(d, body('1b')!);
  if (body('2')) parseBitnami(d, body('2')!);
  if (body('3')) parsePhp(d, body('3')!);
  if (body('3b')) parseFpm(d, body('3b')!);
  if (body('4')) parseWeb(d, body('4')!);
  if (body('4b')) parseCerts(d, body('4b')!);
  if (body('5')) parseLayout(d, body('5')!);
  if (body('5b')) parseSizes(d, body('5b')!);
  if (body('5c')) parsePermissions(d, body('5c')!);
  if (body('6')) parseEnv(d, body('6')!);
  if (body('7')) parseLaravel(d, body('7')!);
  if (body('7b')) parseComposerJson(d, body('7b')!);
  if (body('7c')) parseComposerLock(d, body('7c')!);
  parsePipeline(d, body('8'), body('8b'));
  if (body('9')) parseDatabase(d, body('9')!);
  if (body('10')) parseBackground(d, body('10')!);
  if (body('11')) parseUsers(d, body('11')!);
  if (body('12')) parseSecurity(d, body('12')!);
  if (body('13'))
    d.otherApps = lines(commandBlocks(body('13')!).values().next().value ?? '').filter((l) =>
      l.startsWith('/'),
    );
  for (const v of commandBlocks(body('13') ?? '').values())
    d.otherApps.push(...lines(v).filter((l) => l.startsWith('/')));
  d.otherApps = [...new Set(d.otherApps)];
  return d;
}
