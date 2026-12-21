import { discoveries, migrations, runSteps, serverProfiles, servers, workspaces } from '@tulia/db';
import {
  createRun,
  discoverySteps,
  knownHostsLine,
  latestDiscovery,
  persistDiscovery,
  runDriftScan,
  type StepSpec,
} from '@tulia/ops';
import { idParam } from '@tulia/shared';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { ApiError, badRequest, conflict } from '../errors';
import { audit } from '../services/audit';
import { loadRun } from './runs';
import { getServer } from './servers';

const discoverBody = z.object({
  baseDirectory: z
    .string()
    .regex(/^\/[A-Za-z0-9._/-]*$/)
    .optional(),
  phpExecutable: z
    .string()
    .regex(/^[A-Za-z0-9._/-]+$/)
    .optional(),
});

/**
 * The app folder of a migration's new server: its profile's layout.baseDirectory, from the latest
 * migration that targets this server. Null when the server is no migration's target.
 */
async function profileBaseDirectory(ctx: AppContext, serverId: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ spec: serverProfiles.spec })
    .from(migrations)
    .innerJoin(serverProfiles, eq(serverProfiles.id, migrations.profileId))
    .where(and(eq(migrations.targetServerId, serverId), isNotNull(migrations.profileId)))
    .orderBy(desc(migrations.createdAt))
    .limit(1);
  const base = (row?.spec as { layout?: { baseDirectory?: unknown } } | undefined)?.layout
    ?.baseDirectory;
  return typeof base === 'string' && base.startsWith('/') ? base : null;
}

/**
 * The steps of a full scan of a server. The app folder is, in order: the one asked for, the new
 * server's profile (so a migrated server is scanned where the app was put, even if an earlier scan
 * guessed another folder), the one its previous scan used, then a guess from the SSH user and name.
 */
export async function discoveryStepSpecs(
  ctx: AppContext,
  server: { id: string; name: string; sshUser: string | null },
  opts: z.infer<typeof discoverBody> = {},
): Promise<StepSpec[]> {
  const prev = await latestDiscovery(ctx.db, server.id);
  const prevBase = (prev?.data as { app?: { baseDirectory?: string } } | undefined)?.app
    ?.baseDirectory;
  const input = {
    baseDirectory:
      opts.baseDirectory ??
      (await profileBaseDirectory(ctx, server.id)) ??
      prevBase ??
      (server.sshUser === 'bitnami' ? '/opt/bitnami/nginx/html' : `/var/www/${server.name}`),
    phpExecutable: opts.phpExecutable ?? 'php',
  };
  return discoverySteps.map((op) => ({
    stepKey: op,
    operationId: op,
    serverId: server.id,
    input: op.startsWith('DISCOVER_') ? input : {},
  }));
}

export async function startDiscovery(
  ctx: AppContext,
  workspaceId: string,
  serverId: string,
  actorId: string | null,
  opts: z.infer<typeof discoverBody> = {},
) {
  const server = await getServer(ctx, workspaceId, serverId);
  if (!server.hostKeyPinnedAt)
    throw conflict(`Confirm the identity of ${server.name} (its host key) before scanning it.`);
  const runId = await createRun(ctx.db, ctx.registry, {
    workspaceId,
    kind: 'operation',
    title: `Scan ${server.name}`,
    createdBy: actorId,
    steps: await discoveryStepSpecs(ctx, server, opts),
  });
  await ctx.runner.enqueue(runId);
  return runId;
}

export const discoveryRoutes = (ctx: AppContext) =>
  (async (app) => {
    // Step 2 of "Add server": fetch the host key and show the fingerprint (does not pin).
    app.post(
      '/servers/:id/host-key/scan',
      { schema: { tags: ['discovery'], params: idParam } },
      async (req) => {
        const auth = requirePermission(req, 'servers.write');
        const server = await getServer(ctx, auth.workspaceId, req.params.id);
        const runId = await createRun(ctx.db, ctx.registry, {
          workspaceId: auth.workspaceId,
          kind: 'operation',
          title: `Scan host key of ${server.name}`,
          createdBy: auth.userId,
          steps: [
            {
              stepKey: 'SCAN_HOST_KEY',
              operationId: 'SCAN_HOST_KEY',
              serverId: server.id,
              input: {},
            },
          ],
        });
        // Quick and read-only: run in this request so the wizard can show the fingerprint right away.
        const state = await ctx.engine.executeRun(runId);
        const run = await loadRun(ctx, auth.workspaceId, runId);
        if (state !== 'succeeded') {
          const [step] = await ctx.db.select().from(runSteps).where(eq(runSteps.runId, runId));
          throw new ApiError(
            502,
            'host_key_scan_failed',
            step?.error ?? run.error ?? 'Tulia could not reach the server.',
            { runId },
          );
        }
        const fresh = await getServer(ctx, auth.workspaceId, server.id);
        return {
          runId,
          keyType: fresh.hostKeyType,
          fingerprint: fresh.hostKeyFingerprint,
          knownHostsLine: fresh.hostKey
            ? knownHostsLine(fresh.host, fresh.port, fresh.hostKey)
            : null,
          pinned: Boolean(fresh.hostKeyPinnedAt),
        };
      },
    );

    app.post(
      '/servers/:id/host-key/pin',
      {
        schema: {
          tags: ['discovery'],
          params: idParam,
          body: z.object({ fingerprint: z.string().startsWith('SHA256:') }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'servers.write');
        const server = await getServer(ctx, auth.workspaceId, req.params.id);
        if (!server.hostKeyFingerprint) throw badRequest('Scan the host key first.');
        if (server.hostKeyFingerprint !== req.body.fingerprint) {
          throw conflict(
            'That fingerprint does not match the key the server presented. Scan again and compare carefully.',
          );
        }
        await ctx.db
          .update(servers)
          .set({ hostKeyPinnedAt: new Date() })
          .where(eq(servers.id, server.id));
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'server.host_key_pinned',
          { type: 'server', id: server.id },
          {
            fingerprint: server.hostKeyFingerprint,
          },
        );
        return {
          pinned: true,
          knownHostsLine: knownHostsLine(server.host, server.port, server.hostKey!),
        };
      },
    );

    // Adds the server's host to the remote allowlist (explicit consent, audited).
    app.post(
      '/servers/:id/allow-remote',
      { schema: { tags: ['discovery'], params: idParam } },
      async (req) => {
        const auth = requirePermission(req, 'workspace.manage');
        const server = await getServer(ctx, auth.workspaceId, req.params.id);
        const [ws] = await ctx.db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, auth.workspaceId));
        const list = new Set(ws!.settings.remoteAllowlist ?? []);
        list.add(server.host);
        await ctx.db
          .update(workspaces)
          .set({ settings: { ...ws!.settings, remoteAllowlist: [...list] } })
          .where(eq(workspaces.id, auth.workspaceId));
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'workspace.allowlist_added',
          { type: 'server', id: server.id },
          { host: server.host },
        );
        return { allowlisted: true };
      },
    );

    app.post(
      '/servers/:id/discover',
      { schema: { tags: ['discovery'], params: idParam, body: discoverBody.nullish() } },
      async (req) => {
        const auth = requirePermission(req, 'operations.run');
        const runId = await startDiscovery(
          ctx,
          auth.workspaceId,
          req.params.id,
          auth.userId,
          req.body ?? {},
        );
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'discovery.started',
          { type: 'server', id: req.params.id },
          { runId },
        );
        return { runId };
      },
    );

    app.post(
      '/servers/discover',
      {
        schema: {
          tags: ['discovery'],
          body: z.object({ serverIds: z.array(z.uuid()).min(1).max(100) }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'operations.run');
        const started: { serverId: string; runId: string }[] = [];
        const skipped: { serverId: string; reason: string }[] = [];
        for (const id of req.body.serverIds) {
          try {
            started.push({
              serverId: id,
              runId: await startDiscovery(ctx, auth.workspaceId, id, auth.userId),
            });
          } catch (err) {
            skipped.push({ serverId: id, reason: (err as Error).message });
          }
        }
        await audit(ctx.db, auth.workspaceId, actorOf(req), 'discovery.started', null, {
          servers: started.length,
          skipped: skipped.length,
        });
        return { started, skipped };
      },
    );

    // Report upload (Part C.2 #4): for servers Tulia cannot reach yet.
    app.post(
      '/servers/:id/discovery/upload',
      {
        schema: {
          tags: ['discovery'],
          params: idParam,
          body: z.object({ report: z.string().min(100).max(20_000_000) }),
        },
      },
      async (req, reply) => {
        const auth = requirePermission(req, 'servers.write');
        const server = await getServer(ctx, auth.workspaceId, req.params.id);
        if (!/={10,} 0\. RUN INFO ={10,}/.test(req.body.report)) {
          throw badRequest(
            'This does not look like a tulia-discover.sh report. Upload the .txt file the script printed at the end.',
          );
        }
        const { discoveryId, data } = await persistDiscovery(ctx.db, {
          workspaceId: auth.workspaceId,
          serverId: server.id,
          report: req.body.report,
          source: 'upload',
          actorId: auth.userId,
        });
        const drift = await runDriftScan(ctx.db, {
          workspaceId: auth.workspaceId,
          serverId: server.id,
          discoveryId,
          data,
        });
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'discovery.uploaded',
          { type: 'server', id: server.id },
          {
            discoveryId,
            bytes: req.body.report.length,
            sections: data.sections.length,
            findings: drift.findings.length,
          },
        );
        reply.code(201);
        return { discoveryId, sections: data.sections, findings: drift.findings.length };
      },
    );

    app.get(
      '/servers/:id/discovery',
      { schema: { tags: ['discovery'], params: idParam } },
      async (req) => {
        const auth = requirePermission(req, 'read');
        const server = await getServer(ctx, auth.workspaceId, req.params.id);
        const rows = await ctx.db
          .select({
            id: discoveries.id,
            version: discoveries.version,
            source: discoveries.source,
            createdAt: discoveries.createdAt,
          })
          .from(discoveries)
          .where(eq(discoveries.serverId, server.id))
          .orderBy(desc(discoveries.version))
          .limit(20);
        const latest = await latestDiscovery(ctx.db, server.id);
        return {
          latest: latest
            ? {
                id: latest.id,
                version: latest.version,
                source: latest.source,
                createdAt: latest.createdAt.toISOString(),
                data: latest.data,
              }
            : null,
          history: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
        };
      },
    );
  }) satisfies FastifyPluginAsyncZod;
