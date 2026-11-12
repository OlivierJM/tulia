import { connections, servers } from '@keelson/db';
import {
  AwsLightsailClient,
  githubTokenPermissions,
  lightsailIamPolicy,
  OctokitGitHubClient,
  SlackNotifier,
} from '@keelson/integrations';
import {
  awsConnectionInput,
  connectionSchema,
  githubConnectionInput,
  slackConnectionInput,
} from '@keelson/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { ApiError, notFound } from '../errors';
import { audit } from '../services/audit';

const kindParam = z.object({ kind: z.enum(['aws', 'github', 'slack']) });

const serialize = (c: typeof connections.$inferSelect) => ({
  id: c.id,
  kind: c.kind,
  name: c.name,
  config: c.config,
  status: c.status,
  lastTestedAt: c.lastTestedAt?.toISOString() ?? null,
  lastTestMessage: c.lastTestMessage,
  hasCredentials: Boolean(c.credentialsEnc),
});

type TestResult = { ok: boolean; message: string; details?: unknown };

async function testCredentials(
  ctx: AppContext,
  workspaceId: string,
  kind: 'aws' | 'github' | 'slack',
  creds: Record<string, unknown>,
): Promise<TestResult> {
  try {
    if (kind === 'aws') {
      const client = ctx.integrations.fake
        ? (await ctx.integrations.fakesFor(workspaceId)).lightsail
        : new AwsLightsailClient({
            accessKeyId: String(creds.accessKeyId),
            secretAccessKey: String(creds.secretAccessKey),
          });
      const regions = await client.listRegions();
      const instances = await client.listInstances(String(creds.region ?? 'eu-central-1'));
      return {
        ok: true,
        message: `Connected. ${regions.length} regions, ${instances.length} instances in ${String(creds.region)}.`,
        details: { instances: instances.map((i) => i.name) },
      };
    }
    if (kind === 'github') {
      const client = ctx.integrations.fake
        ? (await ctx.integrations.fakesFor(workspaceId)).github
        : new OctokitGitHubClient(String(creds.token));
      const repos = await client.listRepos();
      return {
        ok: true,
        message: `Connected. The token can see ${repos.length} repositories.`,
        details: { repos: repos.map((r) => r.fullName) },
      };
    }
    if (!ctx.integrations.fake) {
      await new SlackNotifier(String(creds.webhookUrl)).send({
        event: 'run.failed',
        title: 'Keelson test message',
        body: 'Slack notifications are connected.',
        severity: 'info',
      });
    }
    return { ok: true, message: 'Sent a test message to Slack.' };
  } catch (err) {
    return { ok: false, message: `Connection failed: ${(err as Error).message}` };
  }
}

export const connectionRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get(
      '/connections',
      {
        schema: {
          tags: ['connections'],
          response: { 200: z.object({ items: z.array(connectionSchema) }) },
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const rows = await ctx.db
          .select()
          .from(connections)
          .where(eq(connections.workspaceId, auth.workspaceId));
        return { items: rows.map(serialize) };
      },
    );

    const upsert = async (
      req: FastifyRequest,
      kind: 'aws' | 'github' | 'slack',
      creds: Record<string, unknown>,
      config: Record<string, unknown>,
      name: string,
    ) => {
      const auth = requirePermission(req, 'connections.manage');
      const result = await testCredentials(ctx, auth.workspaceId, kind, creds);
      const values = {
        workspaceId: auth.workspaceId,
        kind,
        name,
        config,
        credentialsEnc: await ctx.vault.encrypt(JSON.stringify(creds)),
        status: result.ok ? 'connected' : 'failed',
        lastTestedAt: new Date(),
        lastTestMessage: result.message,
      };
      const [existing] = await ctx.db
        .select()
        .from(connections)
        .where(and(eq(connections.workspaceId, auth.workspaceId), eq(connections.kind, kind)));
      const [row] = existing
        ? await ctx.db
            .update(connections)
            .set(values)
            .where(eq(connections.id, existing.id))
            .returning()
        : await ctx.db.insert(connections).values(values).returning();
      await audit(
        ctx.db,
        auth.workspaceId,
        actorOf(req),
        'connection.saved',
        { type: 'connection', id: row!.id },
        {
          kind,
          status: values.status,
        },
      );
      return { connection: serialize(row!), test: result };
    };

    const response = {
      200: z.object({
        connection: connectionSchema,
        test: z.object({ ok: z.boolean(), message: z.string(), details: z.unknown().optional() }),
      }),
    };

    app.put(
      '/connections/aws',
      { schema: { tags: ['connections'], body: awsConnectionInput, response } },
      async (req) =>
        upsert(
          req,
          'aws',
          req.body,
          { region: req.body.region, accessKeyIdSuffix: req.body.accessKeyId.slice(-4) },
          'AWS Lightsail',
        ),
    );
    app.put(
      '/connections/github',
      { schema: { tags: ['connections'], body: githubConnectionInput, response } },
      async (req) => upsert(req, 'github', req.body, { repos: req.body.repos }, 'GitHub'),
    );
    app.put(
      '/connections/slack',
      { schema: { tags: ['connections'], body: slackConnectionInput, response } },
      async (req) =>
        upsert(
          req,
          'slack',
          { webhookUrl: req.body.webhookUrl },
          { channel: req.body.channel },
          'Slack',
        ),
    );

    app.post(
      '/connections/:kind/test',
      { schema: { tags: ['connections'], params: kindParam } },
      async (req) => {
        const auth = requirePermission(req, 'connections.manage');
        const [row] = await ctx.db
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.workspaceId, auth.workspaceId),
              eq(connections.kind, req.params.kind),
            ),
          );
        if (!row?.credentialsEnc) throw notFound('Connection');
        const creds = { ...row.config, ...JSON.parse(await ctx.vault.decrypt(row.credentialsEnc)) };
        const result = await testCredentials(ctx, auth.workspaceId, req.params.kind, creds);
        await ctx.db
          .update(connections)
          .set({
            status: result.ok ? 'connected' : 'failed',
            lastTestedAt: new Date(),
            lastTestMessage: result.message,
          })
          .where(eq(connections.id, row.id));
        return result;
      },
    );

    app.delete(
      '/connections/:kind',
      { schema: { tags: ['connections'], params: kindParam } },
      async (req, reply) => {
        const auth = requirePermission(req, 'connections.manage');
        const [row] = await ctx.db
          .delete(connections)
          .where(
            and(
              eq(connections.workspaceId, auth.workspaceId),
              eq(connections.kind, req.params.kind),
            ),
          )
          .returning();
        if (row)
          await audit(
            ctx.db,
            auth.workspaceId,
            actorOf(req),
            'connection.removed',
            { type: 'connection', id: row.id },
            { kind: row.kind },
          );
        return reply.code(204).send();
      },
    );

    app.get('/integrations/aws/policy', { schema: { tags: ['connections'] } }, async (req) => {
      requirePermission(req, 'read');
      return { policy: lightsailIamPolicy };
    });

    app.get(
      '/integrations/github/permissions',
      { schema: { tags: ['connections'] } },
      async (req) => {
        requirePermission(req, 'read');
        return { permissions: githubTokenPermissions };
      },
    );

    app.get(
      '/integrations/lightsail/instances',
      {
        schema: {
          tags: ['connections'],
          querystring: z.object({ region: z.string().default('eu-central-1') }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const client = await ctx.integrations.lightsail(auth.workspaceId);
        if (!client)
          throw new ApiError(
            409,
            'not_connected',
            'Connect AWS first, or enter the host and port by hand.',
          );
        const registered = await ctx.db
          .select({ instanceName: servers.instanceName, name: servers.name })
          .from(servers)
          .where(eq(servers.workspaceId, auth.workspaceId));
        const names = new Set(registered.flatMap((r) => [r.instanceName, r.name]));
        const items = await client.listInstances(req.query.region);
        return { items: items.map((i) => ({ ...i, registered: names.has(i.name) })) };
      },
    );

    app.get(
      '/integrations/lightsail/bundles',
      {
        schema: {
          tags: ['connections'],
          querystring: z.object({ region: z.string().default('eu-central-1') }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const client = await ctx.integrations.lightsail(auth.workspaceId);
        if (!client) throw new ApiError(409, 'not_connected', 'Connect AWS to see bundle prices.');
        return { items: await client.listBundles(req.query.region) };
      },
    );

    app.get('/integrations/github/repos', { schema: { tags: ['connections'] } }, async (req) => {
      const auth = requirePermission(req, 'read');
      const client = await ctx.integrations.github(auth.workspaceId);
      if (!client) throw new ApiError(409, 'not_connected', 'Connect GitHub first.');
      return { items: await client.listRepos() };
    });
  }) satisfies FastifyPluginAsyncZod;
