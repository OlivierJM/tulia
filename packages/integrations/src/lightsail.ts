/**
 * AWS Lightsail integration. `LightsailClient` is what Tulia needs; `AwsLightsailClient` talks to
 * AWS, `FakeLightsail` keeps instances, static IPs and firewalls in memory for demos and tests.
 */
import { createHash } from 'node:crypto';
import {
  AttachStaticIpCommand,
  LightsailClient as AwsSdkLightsail,
  CloseInstancePublicPortsCommand,
  CreateInstanceSnapshotCommand,
  CreateInstancesCommand,
  DetachStaticIpCommand,
  GetBundlesCommand,
  GetInstanceAccessDetailsCommand,
  GetInstanceCommand,
  GetInstancesCommand,
  GetRegionsCommand,
  GetStaticIpCommand,
  GetStaticIpsCommand,
  OpenInstancePublicPortsCommand,
  PutInstancePublicPortsCommand,
  StopInstanceCommand,
} from '@aws-sdk/client-lightsail';

export interface LightsailInstance {
  name: string;
  region: string;
  availabilityZone: string;
  blueprintId: string;
  bundleId: string;
  publicIp: string | null;
  privateIp: string | null;
  state: 'pending' | 'running' | 'stopping' | 'stopped';
  staticIpName: string | null;
  username: string;
  ramGb: number;
  cpuCount: number;
  diskGb: number;
  tags: Record<string, string>;
  openPorts: number[];
}

export interface LightsailBundle {
  bundleId: string;
  ramGb: number;
  cpuCount: number;
  diskGb: number;
  transferGb: number;
  priceUsdMonthly: number;
  ipv6Only: boolean;
}

export interface PeerRule {
  protocol: 'udp' | 'tcp';
  ports: number[];
  /** A single address, as a /32 CIDR. */
  cidr: string;
}

export interface StaticIp {
  name: string;
  ipAddress: string;
  attachedTo: string | null;
}

export interface CreateInstanceInput {
  name: string;
  availabilityZone: string;
  blueprintId: string;
  bundleId: string;
  tags: Record<string, string>;
  keyPairName?: string;
}

export interface LightsailClient {
  readonly kind: 'aws' | 'fake';
  listRegions(): Promise<{ name: string; displayName: string }[]>;
  listInstances(region: string): Promise<LightsailInstance[]>;
  getInstance(region: string, name: string): Promise<LightsailInstance | null>;
  listBundles(region: string): Promise<LightsailBundle[]>;
  createInstance(region: string, input: CreateInstanceInput): Promise<LightsailInstance>;
  setFirewall(region: string, instanceName: string, ports: number[]): Promise<void>;
  /** Opens ports for one source address only (IPsec peers), leaving other rules alone. */
  openPortsFor(region: string, instanceName: string, rule: PeerRule): Promise<void>;
  closePortsFor(region: string, instanceName: string, rule: PeerRule): Promise<void>;
  getStaticIp(region: string, name: string): Promise<StaticIp | null>;
  /** Every static IP in the region (to find one by address when its name is not known). */
  listStaticIps(region: string): Promise<StaticIp[]>;
  attachStaticIp(region: string, staticIpName: string, instanceName: string): Promise<StaticIp>;
  detachStaticIp(region: string, staticIpName: string): Promise<StaticIp>;
  createSnapshot(region: string, instanceName: string, snapshotName: string): Promise<void>;
  stopInstance(region: string, instanceName: string): Promise<void>;
  /** Host keys as Lightsail reports them (a trusted channel for pinning a new instance). */
  getHostKeys(
    region: string,
    instanceName: string,
  ): Promise<{ algorithm: string; publicKey: string; fingerprint: string }[]>;
}

/** Deterministic simulated host key for a host (shared by FakeLightsail and the fake executor). */
export function fakeHostKey(host: string): {
  keyType: string;
  publicKey: string;
  fingerprint: string;
} {
  const blob = Buffer.concat([
    Buffer.from([0, 0, 0, 11]),
    Buffer.from('ssh-ed25519'),
    Buffer.from([0, 0, 0, 32]),
    createHash('sha256').update(`tulia-demo-host-${host}`).digest(),
  ]);
  return {
    keyType: 'ssh-ed25519',
    publicKey: `ssh-ed25519 ${blob.toString('base64')}`,
    fingerprint: `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`,
  };
}

/** Least-privilege IAM policy shown in the setup wizard (Part C.2 #2). */
export const lightsailIamPolicy = {
  Version: '2012-10-17',
  Statement: [
    {
      Sid: 'TuliaRead',
      Effect: 'Allow',
      Action: [
        'lightsail:GetRegions',
        'lightsail:GetInstance',
        'lightsail:GetInstances',
        'lightsail:GetInstanceState',
        'lightsail:GetBundles',
        'lightsail:GetBlueprints',
        'lightsail:GetStaticIp',
        'lightsail:GetStaticIps',
        'lightsail:GetInstancePortStates',
        'lightsail:GetInstanceSnapshots',
        'lightsail:GetOperation',
        'lightsail:GetInstanceAccessDetails',
      ],
      Resource: '*',
    },
    {
      Sid: 'TuliaChange',
      Effect: 'Allow',
      Action: [
        'lightsail:CreateInstances',
        'lightsail:TagResource',
        'lightsail:PutInstancePublicPorts',
        'lightsail:OpenInstancePublicPorts',
        'lightsail:CloseInstancePublicPorts',
        'lightsail:AttachStaticIp',
        'lightsail:DetachStaticIp',
        'lightsail:CreateInstanceSnapshot',
        'lightsail:StopInstance',
      ],
      Resource: '*',
    },
  ],
} as const;

// ------------------------------------------------------------------ fake

const FAKE_BUNDLES: LightsailBundle[] = [
  {
    bundleId: 'nano_3_0',
    ramGb: 0.5,
    cpuCount: 2,
    diskGb: 20,
    transferGb: 1024,
    priceUsdMonthly: 5,
    ipv6Only: false,
  },
  {
    bundleId: 'micro_3_0',
    ramGb: 1,
    cpuCount: 2,
    diskGb: 40,
    transferGb: 2048,
    priceUsdMonthly: 7,
    ipv6Only: false,
  },
  {
    bundleId: 'small_3_0',
    ramGb: 2,
    cpuCount: 2,
    diskGb: 60,
    transferGb: 3072,
    priceUsdMonthly: 12,
    ipv6Only: false,
  },
  {
    bundleId: 'medium_3_0',
    ramGb: 4,
    cpuCount: 2,
    diskGb: 80,
    transferGb: 4096,
    priceUsdMonthly: 24,
    ipv6Only: false,
  },
  {
    bundleId: 'large_3_0',
    ramGb: 8,
    cpuCount: 2,
    diskGb: 160,
    transferGb: 5120,
    priceUsdMonthly: 44,
    ipv6Only: false,
  },
];

export interface FakeLightsailState {
  instances: Map<string, LightsailInstance>;
  staticIps: Map<string, StaticIp>;
  snapshots: string[];
  /** Per-instance rules opened for one address (IPsec peers). */
  peerRules: Map<string, { protocol: string; port: number; cidr: string }[]>;
  calls: { method: string; args: unknown[] }[];
  /** Calls of getHostKeys that report no key yet, like a real instance that is still booting. */
  hostKeysPendingCalls: number;
}

export class FakeLightsail implements LightsailClient {
  readonly kind = 'fake' as const;
  readonly state: FakeLightsailState = {
    instances: new Map(),
    staticIps: new Map(),
    snapshots: [],
    peerRules: new Map(),
    calls: [],
    hostKeysPendingCalls: 0,
  };
  private ipCounter = 10;

  /** Pre-populate the fake with instances and static IPs. */
  seed(instances: LightsailInstance[], staticIps: StaticIp[] = []): this {
    for (const i of instances) this.state.instances.set(i.name, structuredClone(i));
    for (const s of staticIps) this.state.staticIps.set(s.name, structuredClone(s));
    return this;
  }

  private record(method: string, ...args: unknown[]) {
    this.state.calls.push({ method, args });
  }

  private must(name: string): LightsailInstance {
    const i = this.state.instances.get(name);
    if (!i) throw new Error(`Instance ${name} not found`);
    return i;
  }

  async listRegions() {
    return [
      { name: 'eu-central-1', displayName: 'Frankfurt' },
      { name: 'eu-west-1', displayName: 'Ireland' },
      { name: 'us-east-1', displayName: 'Virginia' },
    ];
  }
  async listInstances(region: string) {
    return [...this.state.instances.values()]
      .filter((i) => i.region === region)
      .map((i) => structuredClone(i));
  }
  async getInstance(_region: string, name: string) {
    const i = this.state.instances.get(name);
    return i ? structuredClone(i) : null;
  }
  async listBundles() {
    return FAKE_BUNDLES;
  }
  async createInstance(region: string, input: CreateInstanceInput) {
    this.record('createInstance', region, input);
    if (this.state.instances.has(input.name))
      throw new Error(`Instance ${input.name} already exists`);
    const bundle = FAKE_BUNDLES.find((b) => b.bundleId === input.bundleId) ?? FAKE_BUNDLES[2]!;
    const inst: LightsailInstance = {
      name: input.name,
      region,
      availabilityZone: input.availabilityZone,
      blueprintId: input.blueprintId,
      bundleId: bundle.bundleId,
      publicIp: `3.120.0.${this.ipCounter++}`,
      privateIp: `172.26.0.${this.ipCounter}`,
      state: 'running',
      staticIpName: null,
      username:
        input.blueprintId.startsWith('ubuntu') || input.blueprintId === 'nginx'
          ? 'ubuntu'
          : 'admin',
      ramGb: bundle.ramGb,
      cpuCount: bundle.cpuCount,
      diskGb: bundle.diskGb,
      tags: input.tags,
      openPorts: [22, 80],
    };
    this.state.instances.set(inst.name, inst);
    return structuredClone(inst);
  }
  async setFirewall(_region: string, name: string, ports: number[]) {
    this.record('setFirewall', name, ports);
    this.must(name).openPorts = [...ports].sort((a, b) => a - b);
  }
  async openPortsFor(_region: string, name: string, rule: PeerRule) {
    this.record('openPortsFor', name, rule);
    this.must(name);
    const rules = this.state.peerRules.get(name) ?? [];
    for (const port of rule.ports)
      if (
        !rules.some((r) => r.protocol === rule.protocol && r.port === port && r.cidr === rule.cidr)
      )
        rules.push({ protocol: rule.protocol, port, cidr: rule.cidr });
    this.state.peerRules.set(name, rules);
  }
  async closePortsFor(_region: string, name: string, rule: PeerRule) {
    this.record('closePortsFor', name, rule);
    const rules = this.state.peerRules.get(name) ?? [];
    this.state.peerRules.set(
      name,
      rules.filter(
        (r) =>
          !(r.protocol === rule.protocol && rule.ports.includes(r.port) && r.cidr === rule.cidr),
      ),
    );
  }
  async getStaticIp(_region: string, name: string) {
    const s = this.state.staticIps.get(name);
    return s ? structuredClone(s) : null;
  }
  async listStaticIps() {
    return [...this.state.staticIps.values()].map((s) => structuredClone(s));
  }
  async attachStaticIp(_region: string, staticIpName: string, instanceName: string) {
    this.record('attachStaticIp', staticIpName, instanceName);
    const ip = this.state.staticIps.get(staticIpName);
    if (!ip) throw new Error(`Static IP ${staticIpName} not found`);
    if (ip.attachedTo)
      throw new Error(`Static IP ${staticIpName} is attached to ${ip.attachedTo}; detach it first`);
    const inst = this.must(instanceName);
    ip.attachedTo = instanceName;
    inst.staticIpName = staticIpName;
    inst.publicIp = ip.ipAddress;
    return structuredClone(ip);
  }
  async detachStaticIp(_region: string, staticIpName: string) {
    this.record('detachStaticIp', staticIpName);
    const ip = this.state.staticIps.get(staticIpName);
    if (!ip) throw new Error(`Static IP ${staticIpName} not found`);
    if (ip.attachedTo) {
      const inst = this.state.instances.get(ip.attachedTo);
      if (inst) {
        inst.staticIpName = null;
        inst.publicIp = `3.120.1.${this.ipCounter++}`;
      }
    }
    ip.attachedTo = null;
    return structuredClone(ip);
  }
  async createSnapshot(_region: string, instanceName: string, snapshotName: string) {
    this.record('createSnapshot', instanceName, snapshotName);
    this.must(instanceName);
    this.state.snapshots.push(snapshotName);
  }
  async stopInstance(_region: string, instanceName: string) {
    this.record('stopInstance', instanceName);
    this.must(instanceName).state = 'stopped';
  }
  async getHostKeys(_region: string, instanceName: string) {
    const inst = this.must(instanceName);
    if (this.state.hostKeysPendingCalls > 0) {
      this.state.hostKeysPendingCalls--;
      return [];
    }
    const k = fakeHostKey(inst.publicIp ?? instanceName);
    return [{ algorithm: k.keyType, publicKey: k.publicKey, fingerprint: k.fingerprint }];
  }
}

// ------------------------------------------------------------------ real AWS

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export class AwsLightsailClient implements LightsailClient {
  readonly kind = 'aws' as const;
  private clients = new Map<string, AwsSdkLightsail>();
  constructor(private readonly credentials: AwsCredentials) {}

  private sdk(region: string): AwsSdkLightsail {
    let c = this.clients.get(region);
    if (!c) {
      c = new AwsSdkLightsail({ region, credentials: this.credentials, maxAttempts: 3 });
      this.clients.set(region, c);
    }
    return c;
  }

  async listRegions() {
    const out = await this.sdk('us-east-1').send(new GetRegionsCommand({}));
    return (out.regions ?? []).map((r) => ({
      name: String(r.name),
      displayName: r.displayName ?? String(r.name),
    }));
  }

  private map(
    i: NonNullable<Awaited<ReturnType<AwsSdkLightsail['send']>>> & Record<string, unknown>,
  ): LightsailInstance {
    // biome-ignore lint/suspicious/noExplicitAny: SDK shape narrowed field by field below
    const x = i as any;
    return {
      name: x.name,
      region: x.location?.regionName ?? '',
      availabilityZone: x.location?.availabilityZone ?? '',
      blueprintId: x.blueprintId ?? '',
      bundleId: x.bundleId ?? '',
      publicIp: x.publicIpAddress ?? null,
      privateIp: x.privateIpAddress ?? null,
      state: (x.state?.name ?? 'pending') as LightsailInstance['state'],
      staticIpName: x.isStaticIp ? (x.staticIpName ?? null) : null,
      username: x.username ?? 'ubuntu',
      ramGb: x.hardware?.ramSizeInGb ?? 0,
      cpuCount: x.hardware?.cpuCount ?? 0,
      diskGb: (x.hardware?.disks ?? []).reduce(
        (n: number, d: { sizeInGb?: number }) => n + (d.sizeInGb ?? 0),
        0,
      ),
      tags: Object.fromEntries(
        (x.tags ?? []).map((t: { key: string; value?: string }) => [t.key, t.value ?? '']),
      ),
      openPorts: (x.networking?.ports ?? []).map((p: { fromPort: number }) => p.fromPort),
    };
  }

  async listInstances(region: string) {
    const out = await this.sdk(region).send(new GetInstancesCommand({}));
    // biome-ignore lint/suspicious/noExplicitAny: see map()
    return (out.instances ?? []).map((i) => this.map(i as any));
  }
  async getInstance(region: string, name: string) {
    try {
      const out = await this.sdk(region).send(new GetInstanceCommand({ instanceName: name }));
      // biome-ignore lint/suspicious/noExplicitAny: see map()
      return out.instance ? this.map(out.instance as any) : null;
    } catch {
      return null;
    }
  }
  async listBundles(region: string) {
    const out = await this.sdk(region).send(new GetBundlesCommand({ includeInactive: false }));
    return (out.bundles ?? [])
      .filter((b) => (b.supportedPlatforms ?? []).includes('LINUX_UNIX'))
      .map((b) => ({
        bundleId: String(b.bundleId),
        ramGb: b.ramSizeInGb ?? 0,
        cpuCount: b.cpuCount ?? 0,
        diskGb: b.diskSizeInGb ?? 0,
        transferGb: b.transferPerMonthInGb ?? 0,
        priceUsdMonthly: b.price ?? 0,
        ipv6Only: (b.bundleId ?? '').includes('ipv6'),
      }));
  }
  async createInstance(region: string, input: CreateInstanceInput) {
    await this.sdk(region).send(
      new CreateInstancesCommand({
        instanceNames: [input.name],
        availabilityZone: input.availabilityZone,
        blueprintId: input.blueprintId,
        bundleId: input.bundleId,
        keyPairName: input.keyPairName,
        tags: Object.entries(input.tags).map(([key, value]) => ({ key, value })),
      }),
    );
    for (let i = 0; i < 60; i++) {
      const inst = await this.getInstance(region, input.name);
      if (inst?.state === 'running') return inst;
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error(`Instance ${input.name} did not reach running state in 5 minutes`);
  }
  async setFirewall(region: string, instanceName: string, ports: number[]) {
    await this.sdk(region).send(
      new PutInstancePublicPortsCommand({
        instanceName,
        portInfos: ports.map((p) => ({ fromPort: p, toPort: p, protocol: 'tcp' })),
      }),
    );
  }
  async openPortsFor(region: string, instanceName: string, rule: PeerRule) {
    for (const port of rule.ports)
      await this.sdk(region).send(
        new OpenInstancePublicPortsCommand({
          instanceName,
          portInfo: { fromPort: port, toPort: port, protocol: rule.protocol, cidrs: [rule.cidr] },
        }),
      );
  }
  async closePortsFor(region: string, instanceName: string, rule: PeerRule) {
    for (const port of rule.ports)
      await this.sdk(region).send(
        new CloseInstancePublicPortsCommand({
          instanceName,
          portInfo: { fromPort: port, toPort: port, protocol: rule.protocol, cidrs: [rule.cidr] },
        }),
      );
  }
  async getStaticIp(region: string, name: string) {
    try {
      const out = await this.sdk(region).send(new GetStaticIpCommand({ staticIpName: name }));
      const s = out.staticIp;
      return s
        ? { name: String(s.name), ipAddress: String(s.ipAddress), attachedTo: s.attachedTo ?? null }
        : null;
    } catch {
      return null;
    }
  }
  async listStaticIps(region: string) {
    const all: StaticIp[] = [];
    let pageToken: string | undefined;
    do {
      const out = await this.sdk(region).send(new GetStaticIpsCommand({ pageToken }));
      for (const s of out.staticIps ?? [])
        all.push({
          name: String(s.name),
          ipAddress: String(s.ipAddress),
          attachedTo: s.attachedTo ?? null,
        });
      pageToken = out.nextPageToken;
    } while (pageToken);
    return all;
  }
  async attachStaticIp(region: string, staticIpName: string, instanceName: string) {
    await this.sdk(region).send(new AttachStaticIpCommand({ staticIpName, instanceName }));
    const s = await this.getStaticIp(region, staticIpName);
    if (!s) throw new Error('Static IP disappeared after attach');
    return s;
  }
  async detachStaticIp(region: string, staticIpName: string) {
    await this.sdk(region).send(new DetachStaticIpCommand({ staticIpName }));
    const s = await this.getStaticIp(region, staticIpName);
    if (!s) throw new Error('Static IP disappeared after detach');
    return s;
  }
  async createSnapshot(region: string, instanceName: string, snapshotName: string) {
    await this.sdk(region).send(
      new CreateInstanceSnapshotCommand({ instanceName, instanceSnapshotName: snapshotName }),
    );
  }
  async stopInstance(region: string, instanceName: string) {
    await this.sdk(region).send(new StopInstanceCommand({ instanceName }));
  }
  async getHostKeys(region: string, instanceName: string) {
    const out = await this.sdk(region).send(
      new GetInstanceAccessDetailsCommand({ instanceName, protocol: 'ssh' }),
    );
    return (out.accessDetails?.hostKeys ?? []).map((k) => ({
      algorithm: String(k.algorithm),
      publicKey: `${k.algorithm} ${k.publicKey}`,
      fingerprint: String(k.fingerprintSHA256 ?? ''),
    }));
  }
}

/** Estimated monthly cost for a bundle, with Lightsail's static IP free while attached. */
export function estimateMonthlyCost(bundle: LightsailBundle): { usd: number; note: string } {
  return {
    usd: bundle.priceUsdMonthly,
    note: 'Instance bundle price; the static IP is free while attached.',
  };
}
