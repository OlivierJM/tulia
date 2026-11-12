/**
 * Parsed, sanitized discovery of one server (Part B.1 "Discovery"). Produced by the analyzers from
 * the DISCOVER_* operations or an uploaded keelson-discover.sh report. Never contains secret values.
 */
export interface KeyValue {
  key: string;
  value: string;
}

export interface EnvKey {
  key: string;
  /** Present only for allowlisted, non-secret keys. */
  value?: string;
  hidden: boolean;
  empty: boolean;
  line: number;
  referencesBitnami: boolean;
}

export interface Hook {
  path: string;
  name: string;
  sha256Prefix: string;
  content: string;
}

export interface TableRow {
  [column: string]: string;
}

export interface DiscoveryData {
  schemaVersion: 1;
  collectedAt: string | null;
  sections: string[];
  runInfo: Record<string, string>;
  system: {
    osId: string | null;
    osVersion: string | null;
    osPrettyName: string | null;
    kernel: string | null;
    cpuCount: number | null;
    memoryTotal: string | null;
    memoryMb: number | null;
    disks: {
      filesystem: string;
      type: string;
      size: string;
      used: string;
      available: string;
      usePercent: string;
      mount: string;
    }[];
    timezone: string | null;
    metadata: Record<string, string>;
    isBitnami: boolean;
    bitnamiComponents: string | null;
  };
  php: {
    version: string | null;
    binary: string | null;
    modules: string[];
    ini: Record<string, string>;
    installedVersions: string[];
    fpm: {
      processes: { user: string; group: string; command: string }[];
      pools: { file: string; settings: Record<string, string> }[];
      user: string | null;
      socket: string | null;
    };
  };
  web: {
    server: 'nginx' | 'apache' | null;
    version: string | null;
    serverNames: string[];
    roots: string[];
    fastcgiPass: string[];
    clientMaxBodySize: string | null;
    fastcgiReadTimeout: string | null;
    usesRealpathRoot: boolean;
    certificates: {
      path: string;
      subject: string | null;
      issuer: string | null;
      notAfter: string | null;
      sans: string | null;
    }[];
  };
  database: {
    connection: string | null;
    host: string | null;
    port: string | null;
    database: string | null;
    engine: string | null;
    version: string | null;
    serverCollation: string | null;
    schemas: { name: string; tables: number; mb: number }[];
    appSchemaMb: number | null;
    appTableCount: number | null;
    tableCollations: Record<string, number>;
    largestTables: { name: string; rows: number; mb: number }[];
    routines: number | null;
    triggers: number | null;
    events: number | null;
    views: number | null;
    grantsFor: string | null;
    appUserIsRoot: boolean | null;
    pendingJobs: number | null;
    failedJobs: number | null;
  };
  app: {
    baseDirectory: string | null;
    current: string | null;
    currentRelease: string | null;
    releases: string[];
    releaseNaming: 'numeric' | 'timestamp' | 'other' | null;
    layout: 'releases' | 'single' | null;
    hasSharedDir: boolean;
    envFile: string | null;
    envInBase: boolean;
    storageInBase: boolean;
    lockPresent: boolean;
    owner: string | null;
    webUser: string | null;
    strayFiles: string[];
    env: EnvKey[];
    duplicateEnvKeys: string[];
    laravelVersion: string | null;
    about: Record<string, string>;
    config: Record<string, string>;
    schedule: string[];
    filesystemsDirPerms: { local: string | null; public: string | null };
    composer: {
      require: Record<string, string>;
      requireDev: Record<string, string>;
      platformPhp: string | null;
      packages: Record<string, string>;
      phpRequirements: { package: string; constraint: string }[];
      extRequirements: Record<string, string[]>;
    };
    sizes: {
      base: string | null;
      uploads: string | null;
      uploadsFiles: number | null;
      storage: string | null;
      storageApp: Record<string, string>;
    };
    permissions: { path: string; owner: string; group: string; mode: string }[];
    acls: boolean;
  };
  pipeline: {
    hooks: Hook[];
    workflows: Hook[];
    driftHits: string[];
    crontabs: Record<string, string[]>;
    cronD: string[];
    supervisorPrograms: string[];
    sudoers: string[];
    timers: string[];
    runningServices: string[];
  };
  users: {
    ids: string[];
    groups: string[];
    sudoRules: string[];
  };
  security: {
    sshd: Record<string, string>;
    hostKeys: { bits: string; fingerprint: string; type: string }[];
    authorizedKeys: { file: string; fingerprints: string[] }[];
    listening: { address: string; process: string }[];
    ufw: string | null;
    fail2ban: string | null;
    unattendedUpgrades: boolean | null;
    pendingUpgrades: number | null;
  };
  otherApps: string[];
}
