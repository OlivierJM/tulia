import { migrations, serverProfiles, servers } from '@tulia/db';
import { generateKit, KIT_VERSION, type KitOptions } from '@tulia/kit-laravel-release';
import { latestDiscovery } from '@tulia/ops';
import { type DiscoveryData, idParam, serverProfileSpecSchema } from '@tulia/shared';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import { ApiError, badRequest } from '../errors';
import { audit } from '../services/audit';
import { loadMigration } from '../services/plans';

const changeSetParam = z.object({ id: z.uuid(), changeSet: z.enum(['pipeline', 'php']) });

/** Builds the kit for a migration from the app repository (GitHub) and the old server's scan. */
export async function kitFor(ctx: AppContext, workspaceId: string, migrationId: string) {
  const m = await loadMigration(ctx, workspaceId, migrationId);
  if (!m.profileId) throw badRequest('Choose a server profile first.');
  const [prof] = await ctx.db
    .select()
    .from(serverProfiles)
    .where(eq(serverProfiles.id, m.profileId));
  const profile = serverProfileSpecSchema.parse(prof!.spec);
  if (!profile.ci)
    throw badRequest('The profile has no ci section (repository, host variable and secrets).');
  const [source] = await ctx.db.select().from(servers).where(eq(servers.id, m.sourceServerId));
  const disc = await latestDiscovery(ctx.db, m.sourceServerId);
  const data = disc?.data as unknown as DiscoveryData | undefined;
  const prefix = profile.ci.hostVariable.replace(/_HOST$/, '');
  const workflowName = prefix.toLowerCase();
  const options: KitOptions = {
    deployWorkflow: `.github/workflows/${workflowName}.yml`,
    deployJob: `deploy-${workflowName}`,
    variablePrefix: prefix,
    current: {
      host: profile.instance.staticIp ?? source?.publicIp ?? source?.host ?? '',
      sshUser: source?.sshUser ?? 'bitnami',
      baseDirectory: `${data?.app.baseDirectory ?? '/opt/bitnami/nginx/html'}/`,
      phpExecutable: 'php',
    },
    rehearsal: {
      baseDirectory: profile.layout.baseDirectory,
      sshUser: profile.ssh.user,
      phpExecutable: profile.runtime.phpExecutable,
    },
    targetPhp: profile.runtime.phpVersion,
    ...(profile.ci.slackChannel ? { slackChannel: profile.ci.slackChannel } : {}),
    ...(profile.ci.branch ? { branch: profile.ci.branch } : {}),
  };
  const gh = await ctx.integrations.github(workspaceId);
  const paths = [
    '.github/deployment/hooks/flush-opcache.sh',
    '.github/deployment/deploy.sh',
    options.deployWorkflow,
    '.github/workflows/production.yml',
    '.github/workflows/deploy-rehearsal.yml',
    '.github/workflows/deploy-staging.yml',
    'composer.json',
  ];
  // Every workflow, not only the deploy ones: a PR build or a second production workflow on the old
  // PHP fails once composer.json requires the new version.
  if (gh)
    for (const p of await gh.listFiles(profile.ci.repo, '.github/workflows', profile.ci.branch))
      if (/\.ya?ml$/.test(p) && !paths.includes(p)) paths.push(p);
  const files: Record<string, string> = {};
  for (const p of paths) {
    const content = gh ? await gh.getFile(profile.ci.repo, p, profile.ci.branch) : null;
    if (content !== null) files[p] = content;
  }
  // Without GitHub, the deploy scripts scanned on the server are byte-for-byte the repository's.
  for (const h of data?.pipeline.hooks ?? []) {
    const rel = h.path.slice(h.path.indexOf('.github/'));
    if (rel.startsWith('.github/') && files[rel] === undefined) files[rel] = h.content;
  }
  return { m, profile, options, changeSets: generateKit(files, options), github: Boolean(gh) };
}

export const kitRoutes = (ctx: AppContext) =>
  (async (app) => {
    app.get('/migrations/:id/kit', { schema: { tags: ['kit'], params: idParam } }, async (req) => {
      const auth = requirePermission(req, 'read');
      const k = await kitFor(ctx, auth.workspaceId, req.params.id);
      return {
        kit: 'laravel-release',
        version: KIT_VERSION,
        repo: k.profile.ci!.repo,
        githubConnected: k.github,
        pullRequests: (k.m.draft.kit as Record<string, unknown> | undefined) ?? {},
        changeSets: k.changeSets.map((c) => ({
          id: c.id,
          title: c.title,
          body: c.body,
          files: c.files
            .filter((f) => f.before !== f.after)
            .map((f) => ({ path: f.path, isNew: f.before === null })),
          warnings: c.warnings,
          variables: c.variables,
          patch: c.patch,
        })),
      };
    });

    app.get(
      '/migrations/:id/kit/:changeSet/patch',
      { schema: { tags: ['kit'], params: changeSetParam } },
      async (req, reply) => {
        const auth = requirePermission(req, 'read');
        const k = await kitFor(ctx, auth.workspaceId, req.params.id);
        const c = k.changeSets.find((x) => x.id === req.params.changeSet)!;
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'kit.patch_downloaded',
          { type: 'migration', id: k.m.id },
          { changeSet: c.id },
        );
        return reply
          .header('content-type', 'text/x-patch; charset=utf-8')
          .header(
            'content-disposition',
            `attachment; filename="tulia-${k.profile.name}-${c.id}.patch"`,
          )
          .send(c.patch);
      },
    );

    // Opens the change set as a pull request. The caller confirms by typing the repository name.
    app.post(
      '/migrations/:id/kit/:changeSet/pull-request',
      {
        schema: {
          tags: ['kit'],
          params: changeSetParam,
          body: z.object({ confirmRepo: z.string() }),
        },
      },
      async (req) => {
        const auth = requirePermission(req, 'migrations.write');
        const k = await kitFor(ctx, auth.workspaceId, req.params.id);
        const repo = k.profile.ci!.repo;
        if (req.body.confirmRepo !== repo)
          throw new ApiError(
            400,
            'confirmation_mismatch',
            `Type the repository name "${repo}" to open the pull request.`,
          );
        const gh = await ctx.integrations.github(auth.workspaceId);
        if (!gh)
          throw new ApiError(
            409,
            'not_connected',
            'Connect GitHub first, or download the patch instead.',
          );
        if (gh.kind !== 'fake' && ctx.config.TULIA_ALLOW_REMOTE !== '1')
          throw new ApiError(
            409,
            'remote_disabled',
            'GitHub changes are disabled. Set TULIA_ALLOW_REMOTE=1, or download the patch.',
          );
        const c = k.changeSets.find((x) => x.id === req.params.changeSet)!;
        const files = c.files
          .filter((f) => f.before !== f.after)
          .map((f) => ({ path: f.path, content: f.after }));
        if (files.length === 0) throw badRequest('The repository already has these changes.');
        // Seed the variables first, with today's values, so merging changes nothing.
        for (const [name, value] of Object.entries(c.variables)) {
          if ((await gh.getVariable(repo, name)) === null) await gh.setVariable(repo, name, value);
        }
        const pr = await gh.createPullRequest(repo, {
          title: c.title,
          body: c.body,
          branch: `tulia/kit-${c.id}-${k.m.id.slice(0, 8)}`,
          ...(k.profile.ci!.branch ? { base: k.profile.ci!.branch } : {}),
          files,
        });
        const kit = {
          ...((k.m.draft.kit as Record<string, unknown>) ?? {}),
          [c.id]: { number: pr.number, url: pr.url, openedAt: new Date().toISOString() },
        };
        await ctx.db
          .update(migrations)
          .set({ draft: { ...k.m.draft, kit } })
          .where(eq(migrations.id, k.m.id));
        await audit(
          ctx.db,
          auth.workspaceId,
          actorOf(req),
          'kit.pull_request_opened',
          { type: 'migration', id: k.m.id },
          { repo, changeSet: c.id, number: pr.number, variables: Object.keys(c.variables) },
        );
        return pr;
      },
    );
  }) satisfies FastifyPluginAsyncZod;
