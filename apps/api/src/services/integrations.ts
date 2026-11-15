/**
 * Resolves the integrations for a workspace. With TULIA_FAKE_INTEGRATIONS=1 every workspace gets
 * in-memory fakes seeded from its registered servers plus the Sekela catalog (Part E.9); otherwise
 * clients are built from the workspace's encrypted connection credentials.
 */
import { connections, type Db, notifications, servers, workspaces } from '@tulia/db';
import type { Vault } from '@tulia/db/crypto';
import {
  AwsLightsailClient,
  EmailNotifier,
  FakeGitHub,
  FakeLightsail,
  FakeNotifier,
  type GitHubClient,
  type LightsailClient,
  type LightsailInstance,
  MultiNotifier,
  type Notification,
  type Notifier,
  OctokitGitHubClient,
  SlackNotifier,
} from '@tulia/integrations';
import { demoRepoFiles } from '@tulia/ops';
import { and, eq } from 'drizzle-orm';

export interface WorkspaceFakes {
  lightsail: FakeLightsail;
  github: FakeGitHub;
  notifier: FakeNotifier;
}

const instance = (over: Partial<LightsailInstance> & { name: string }): LightsailInstance => ({
  region: 'eu-central-1',
  availabilityZone: 'eu-central-1a',
  blueprintId: 'nginx',
  bundleId: 'small_3_0',
  publicIp: null,
  privateIp: null,
  state: 'running',
  staticIpName: null,
  username: 'ubuntu',
  ramGb: 2,
  cpuCount: 2,
  diskGb: 60,
  tags: {},
  openPorts: [22, 80, 443],
  ...over,
});

/** The Sekela fleet as it exists in Lightsail today (Part G.1), for the fake catalog. */
export const sekelaCatalog: {
  instances: LightsailInstance[];
  staticIps: { name: string; ipAddress: string; attachedTo: string | null }[];
} = {
  instances: [
    instance({
      name: 'sekela-staging-bitnami',
      blueprintId: 'nginx_1_23',
      bundleId: 'nano_3_0',
      publicIp: '35.158.230.232',
      privateIp: '172.26.10.4',
      staticIpName: 'sekela-staging-ip',
      username: 'bitnami',
      ramGb: 0.5,
      diskGb: 20,
    }),
    instance({
      name: 'sekela-production-bitnami',
      blueprintId: 'nginx_1_23',
      bundleId: 'micro_3_0',
      publicIp: '3.77.248.246',
      privateIp: '172.26.10.9',
      staticIpName: 'sekela-production-ip',
      username: 'bitnami',
      ramGb: 1,
      diskGb: 40,
    }),
  ],
  staticIps: [
    {
      name: 'sekela-staging-ip',
      ipAddress: '35.158.230.232',
      attachedTo: 'sekela-staging-bitnami',
    },
    {
      name: 'sekela-production-ip',
      ipAddress: '3.77.248.246',
      attachedTo: 'sekela-production-bitnami',
    },
  ],
};

export const SEKELA_REPO = 'Support-Education/sekela_backend';

export class IntegrationProvider {
  private readonly fakes = new Map<string, WorkspaceFakes>();

  constructor(
    private readonly db: Db,
    private readonly vault: Vault,
    readonly fake: boolean,
    private readonly smtp?: { url?: string | undefined; from: string },
  ) {}

  /** In fake mode: the per-workspace fakes (created and seeded on first use). */
  async fakesFor(workspaceId: string): Promise<WorkspaceFakes> {
    let f = this.fakes.get(workspaceId);
    if (f) return f;
    const lightsail = new FakeLightsail().seed(sekelaCatalog.instances, sekelaCatalog.staticIps);
    const rows = await this.db.select().from(servers).where(eq(servers.workspaceId, workspaceId));
    for (const s of rows) {
      const name = s.instanceName ?? s.name;
      if (s.provider !== 'lightsail' || lightsail.state.instances.has(name)) continue;
      lightsail.seed(
        [
          instance({
            name,
            region: s.region ?? 'eu-central-1',
            publicIp: s.publicIp,
            staticIpName: s.staticIpName,
            blueprintId: s.blueprint ?? 'nginx',
          }),
        ],
        s.staticIpName && s.publicIp
          ? [{ name: s.staticIpName, ipAddress: s.publicIp, attachedTo: name }]
          : [],
      );
    }
    const github = new FakeGitHub();
    const sekela = github.addRepo(
      SEKELA_REPO,
      ['staging.yml', 'production.yml', 'deploy-rehearsal.yml'],
      {
        STAGING_HOST: '35.158.230.232',
        STAGING_SSH_USER: 'bitnami',
        STAGING_BASE_DIR: '/opt/bitnami/nginx/html/',
        STAGING_PHP: 'php',
      },
    );
    for (const [path, content] of Object.entries(demoRepoFiles())) sekela.files.set(path, content);
    github.addRepo('Support-Education/sekela_admin', ['deploy.yml']);
    f = { lightsail, github, notifier: new FakeNotifier() };
    this.fakes.set(workspaceId, f);
    return f;
  }

  private async credentials<T>(
    workspaceId: string,
    kind: 'aws' | 'github' | 'slack' | 'smtp',
  ): Promise<{ creds: T; config: Record<string, unknown> } | null> {
    const [row] = await this.db
      .select()
      .from(connections)
      .where(and(eq(connections.workspaceId, workspaceId), eq(connections.kind, kind)));
    if (!row?.credentialsEnc) return null;
    return {
      creds: JSON.parse(await this.vault.decrypt(row.credentialsEnc)) as T,
      config: row.config,
    };
  }

  async lightsail(workspaceId: string): Promise<LightsailClient | null> {
    if (this.fake) return (await this.fakesFor(workspaceId)).lightsail;
    const c = await this.credentials<{ accessKeyId: string; secretAccessKey: string }>(
      workspaceId,
      'aws',
    );
    return c ? new AwsLightsailClient(c.creds) : null;
  }

  async github(workspaceId: string): Promise<GitHubClient | null> {
    if (this.fake) return (await this.fakesFor(workspaceId)).github;
    const c = await this.credentials<{ token: string }>(workspaceId, 'github');
    return c ? new OctokitGitHubClient(c.creds.token) : null;
  }

  /**
   * Records an in-app notification (the bell) and sends it to Slack/email when the workspace has
   * that event switched on. Delivery failures are recorded, never thrown.
   */
  async notify(workspaceId: string, n: Notification): Promise<void> {
    const [ws] = await this.db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    const events = ws?.settings.notifications?.events;
    const wanted =
      !events ||
      events.length === 0 ||
      events.includes(n.event) ||
      (n.event.startsWith('cutover.') && events.includes('cutover.started'));
    let delivery: Record<string, unknown> = { sent: false };
    if (wanted) {
      try {
        await (await this.notifier(workspaceId)).send(n);
        delivery = { sent: true };
      } catch (err) {
        delivery = { sent: false, error: (err as Error).message };
      }
    }
    await this.db.insert(notifications).values({
      workspaceId,
      event: n.event,
      title: n.title,
      body: n.body,
      link: n.link ?? null,
      delivery,
    });
  }

  /** Where go-live notifications go (the readiness checklist shows them). */
  async notificationChannels(workspaceId: string): Promise<string[]> {
    if (this.fake) return ['demo notifier'];
    const out: string[] = [];
    if (await this.credentials(workspaceId, 'slack')) out.push('Slack');
    if (this.smtp?.url) out.push('email');
    return out;
  }

  async notifier(workspaceId: string): Promise<Notifier> {
    if (this.fake) return (await this.fakesFor(workspaceId)).notifier;
    const out: Notifier[] = [];
    const slack = await this.credentials<{ webhookUrl: string }>(workspaceId, 'slack');
    if (slack) out.push(new SlackNotifier(slack.creds.webhookUrl));
    if (this.smtp?.url) {
      const [ws] = await this.db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
      out.push(
        new EmailNotifier(
          this.smtp.url,
          this.smtp.from,
          ws?.settings.notifications?.emailRecipients ?? [],
        ),
      );
    }
    return new MultiNotifier(out);
  }
}
