/**
 * CI integration (Part F 7.2, G.9): pointing the app's GitHub Actions deploy at a server, test deploys
 * and freezing deploys. Secret values (deploy key) are read in memory and never logged.
 */
import { migrations, rehearsals, runs, sshKeys } from '@tulia/db';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { knownHostsLine } from './host-key';
import { resolveRehearsalWorkflow } from './rehearsal-workflow';
import { runScript } from './remote';
import { type AnyOperation, defineOperation, type OpContext, type ServerRow } from './types';

const repoSchema = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const varName = z.string().regex(/^[A-Z][A-Z0-9_]*$/);

async function privateKeyOf(ctx: OpContext, keyId: string | null, label: string): Promise<string> {
  if (!keyId) throw new Error(`No SSH key is registered for ${label}.`);
  const [k] = await ctx.db.select().from(sshKeys).where(eq(sshKeys.id, keyId));
  if (!k) throw new Error(`The SSH key for ${label} no longer exists.`);
  const value = await ctx.vault.decrypt(k.privateKeyEnc);
  ctx.redactor.addSecret(value);
  return value;
}

async function deployKeyId(
  ctx: OpContext,
  user: string,
  server: ServerRow,
): Promise<string | null> {
  const [k] = await ctx.db
    .select()
    .from(sshKeys)
    .where(
      and(eq(sshKeys.workspaceId, ctx.workspaceId), eq(sshKeys.name, `${user}@${server.name}`)),
    );
  return k?.id ?? null;
}

function hostLine(server: ServerRow): string {
  if (!server.hostKey) throw new Error(`${server.name} has no pinned host key.`);
  return knownHostsLine(server.publicIp ?? server.host, server.port, server.hostKey);
}

export const SET_CI_TARGET = defineOperation({
  id: 'SET_CI_TARGET',
  title: 'Point CI at a server',
  description:
    "Updates the app repository's deploy variables (host, SSH user, base directory, PHP binary) and the deploy key and known_hosts secrets through the GitHub API. For production it keeps the previous values so rollback can restore them; for test deploys it only sets the REHEARSAL_* values.",
  tier: 'additive',
  kind: 'api',
  input: z.object({
    purpose: z.enum(['rehearsal', 'production', 'rollback']),
    repo: repoSchema,
    variablePrefix: varName.default('STAGING'),
    knownHostsSecret: varName.default('TEST_SSH_KNOWN_HOSTS'),
    sshKeySecret: varName.default('TEST_SSH_KEY'),
    deployUser: z.string().default('deploy'),
    baseDirectory: z.string().default('/var/www/app'),
    phpExecutable: z.string().default('php8.3'),
  }),
  output: z.object({ variables: z.array(z.string()), secrets: z.array(z.string()) }),
  timeoutMs: 120_000,
  allowedPaths: [],
  privilege: 'user',
  retries: 2,
  idempotencyKey: (i, s) => `ci-target:${i.purpose}:${i.repo}:${s?.id}`,
  execute: async (input, ctx) => {
    const gh = await ctx.github();
    const target = ctx.roles.target ?? ctx.server;
    const source = ctx.roles.source;
    if (!target) throw new Error('SET_CI_TARGET needs the new server.');
    const p = input.variablePrefix;
    const setVars: string[] = [];
    const setSecrets: string[] = [];
    const setVar = async (k: string, v: string) => {
      await gh.setVariable(input.repo, k, v);
      setVars.push(k);
      ctx.log(`${k} = ${v}`);
    };
    const setSecret = async (k: string, v: string) => {
      await gh.setSecret(input.repo, k, v);
      setSecrets.push(k);
      ctx.log(`${k} updated (value not shown)`);
    };
    if (input.purpose === 'rehearsal') {
      await setVar('REHEARSAL_HOST', target.publicIp ?? target.host);
      await setSecret(
        'DEPLOY_SSH_KEY',
        await privateKeyOf(
          ctx,
          await deployKeyId(ctx, input.deployUser, target),
          `${input.deployUser}@${target.name}`,
        ),
      );
      await setSecret('REHEARSAL_KNOWN_HOSTS', hostLine(target));
    } else if (input.purpose === 'production') {
      const [m] = ctx.roles.migrationId
        ? await ctx.db.select().from(migrations).where(eq(migrations.id, ctx.roles.migrationId))
        : [];
      const names = [`${p}_HOST`, `${p}_SSH_USER`, `${p}_BASE_DIR`, `${p}_PHP`];
      if (m && !(m.draft.ciPrevious as object | undefined)) {
        const previous: Record<string, string | null> = {};
        for (const n of names) previous[n] = await gh.getVariable(input.repo, n);
        await ctx.db
          .update(migrations)
          .set({ draft: { ...m.draft, ciPrevious: previous } })
          .where(eq(migrations.id, m.id));
        ctx.log(`Saved the previous values of ${names.join(', ')} for rollback.`);
      }
      await setVar(`${p}_HOST`, target.publicIp ?? target.host);
      await setVar(`${p}_SSH_USER`, input.deployUser);
      await setVar(`${p}_BASE_DIR`, input.baseDirectory);
      await setVar(`${p}_PHP`, input.phpExecutable);
      await setSecret(
        input.sshKeySecret,
        await privateKeyOf(
          ctx,
          await deployKeyId(ctx, input.deployUser, target),
          `${input.deployUser}@${target.name}`,
        ),
      );
      await setSecret(input.knownHostsSecret, hostLine(target));
    } else {
      if (!source) throw new Error('Rollback needs the old server.');
      const [m] = ctx.roles.migrationId
        ? await ctx.db.select().from(migrations).where(eq(migrations.id, ctx.roles.migrationId))
        : [];
      const previous = (m?.draft.ciPrevious as Record<string, string | null> | undefined) ?? {};
      if (Object.keys(previous).length === 0)
        throw new Error('No previous CI values were saved; restore them by hand.');
      for (const [k, v] of Object.entries(previous)) if (v !== null) await setVar(k, v);
      await setSecret(input.sshKeySecret, await privateKeyOf(ctx, source.sshKeyId, source.name));
      await setSecret(input.knownHostsSecret, hostLine(source));
    }
    return {
      output: { variables: setVars, secrets: setSecrets },
      changes: [`Updated ${[...setVars, ...setSecrets].join(', ')} in ${input.repo}`],
    };
  },
});

function freezeOp(id: 'FREEZE_DEPLOYS' | 'UNFREEZE_DEPLOYS', frozen: boolean) {
  return defineOperation({
    id,
    title: frozen ? 'Pause deploys' : 'Resume deploys',
    description: frozen
      ? 'Sets the repository variable DEPLOY_FROZEN to true; the updated deploy script skips the deploy job while it is set, so nothing ships during go-live.'
      : 'Sets DEPLOY_FROZEN back to false so deploys run again.',
    tier: 'cutover',
    kind: 'api',
    input: z.object({ repo: repoSchema.nullable() }),
    output: z.object({ frozen: z.boolean() }),
    timeoutMs: 60_000,
    allowedPaths: [],
    privilege: 'user',
    rollback: frozen ? 'UNFREEZE_DEPLOYS' : 'FREEZE_DEPLOYS',
    idempotencyKey: (i) => `${id}:${i.repo}`,
    execute: async (input, ctx) => {
      if (!input.repo) throw new Error('The profile has no CI repository.');
      const gh = await ctx.github();
      await gh.setVariable(input.repo, 'DEPLOY_FROZEN', frozen ? 'true' : 'false');
      ctx.log(`DEPLOY_FROZEN = ${frozen}`);
      return {
        output: { frozen },
        changes: [`Deploys ${frozen ? 'paused' : 'resumed'} for ${input.repo}`],
      };
    },
  });
}

export const FREEZE_DEPLOYS = freezeOp('FREEZE_DEPLOYS', true);
export const UNFREEZE_DEPLOYS = freezeOp('UNFREEZE_DEPLOYS', false);

async function scriptResult(ctx: OpContext, server: ServerRow, script: string, args: string[]) {
  return (await runScript(ctx, server, script, args)).results;
}

export const DISPATCH_REHEARSAL = defineOperation({
  id: 'DISPATCH_REHEARSAL',
  title: 'Test deploys a deploy',
  description:
    "Dispatches the app's test deploy workflow, follows the GitHub run, then checks the new server: current points to the new release, PHP-FPM was reloaded, the release count, permissions, and that the .env database is the new server's. Two passes on the current plan version unlock go-live.",
  tier: 'additive',
  kind: 'api',
  input: z.object({
    repo: repoSchema,
    workflow: z
      .string()
      .regex(/^[\w.-]+\.ya?ml$/)
      .default('deploy-rehearsal.yml'),
    ref: z.string().default('main'),
    attempt: z.number().int().min(1).default(1),
    baseDirectory: z.string().default('/var/www/app'),
    keepReleases: z.number().int().default(5),
    deployUser: z.string().default('deploy'),
    webUser: z.string().default('www-data'),
    database: z
      .string()
      .regex(/^[A-Za-z0-9_]+$/)
      .default('app'),
    phpExecutable: z
      .string()
      .regex(/^php[0-9.]*$/)
      .default('php8.3'),
    timeoutMinutes: z.number().int().min(1).max(120).default(30),
  }),
  output: z.object({
    githubRunId: z.string(),
    url: z.string(),
    passed: z.boolean(),
    checks: z.array(z.object({ name: z.string(), passed: z.boolean() })),
  }),
  timeoutMs: 2 * 3_600_000,
  allowedPaths: [],
  privilege: 'user',
  retries: 0,
  idempotencyKey: (i) => `rehearsal:${i.repo}:${i.attempt}`,
  execute: async (input, ctx) => {
    const target = ctx.roles.target ?? ctx.server;
    if (!target) throw new Error('DISPATCH_REHEARSAL needs the new server.');
    const gh = await ctx.github();
    const workflow = await resolveRehearsalWorkflow(
      gh,
      input.repo,
      input.workflow,
      input.ref,
      target.publicIp ?? target.host,
    );
    const before = await scriptResult(ctx, target, 'fpm-reloads.sh', [
      input.phpExecutable.replace(/^php/, '') || '8.3',
    ]);
    const newestBefore =
      (await scriptResult(ctx, target, 'newest-release.sh', [input.baseDirectory])).newest ?? '0';
    const [run] = ctx.runId ? await ctx.db.select().from(runs).where(eq(runs.id, ctx.runId)) : [];
    const [rec] = await ctx.db
      .insert(rehearsals)
      .values({
        workspaceId: ctx.workspaceId,
        migrationId: ctx.roles.migrationId!,
        planVersion: run?.planVersion ?? 0,
        runId: ctx.runId,
        status: 'running',
      })
      .returning();
    const fail = async (
      why: string,
      checks: { name: string; passed: boolean; detail?: string }[] = [],
    ) => {
      await ctx.db
        .update(rehearsals)
        .set({ status: 'failed', checks })
        .where(eq(rehearsals.id, rec!.id));
      await ctx.notify({
        event: 'rehearsal.result',
        title: `Test deploy ${input.attempt} failed`,
        body: why,
        link: `/migrations/${ctx.roles.migrationId}`,
        severity: 'warning',
      });
      throw new Error(why);
    };
    ctx.log(
      `Dispatching ${workflow} on ${input.repo}@${input.ref} (test deploy ${input.attempt})…`,
    );
    const startedAt = new Date().toISOString();
    const deadline = Date.now() + input.timeoutMinutes * 60_000;
    let gr: Awaited<ReturnType<typeof gh.dispatchWorkflow>>;
    try {
      gr = await gh.dispatchWorkflow(input.repo, workflow, input.ref, {});
    } catch (err) {
      // GitHub starts a workflow on demand only when the file is on the default branch. With the
      // pipeline changes on another branch, the test deploy is started by a push to that branch.
      const status = (err as { status?: number }).status;
      if (status !== 404 && status !== 422) throw err;
      ctx.log(
        `GitHub will not start ${workflow} on demand because it is not on the default branch. Push a commit to ${input.ref} to start test deploy ${input.attempt}; waiting up to ${input.timeoutMinutes} minutes…`,
      );
      await ctx.notify({
        event: 'rehearsal.result',
        title: `Push to ${input.ref} to start test deploy ${input.attempt}`,
        body: `Tulia is waiting for a push to ${input.ref} to run ${workflow}.`,
        link: `/migrations/${ctx.roles.migrationId}`,
        severity: 'info',
      });
      let found: Awaited<ReturnType<typeof gh.findPushRun>> = null;
      while (!found) {
        if (ctx.signal.aborted) await fail('Cancelled while waiting for a push.');
        if (Date.now() > deadline)
          await fail(
            `No push to ${input.ref} started ${workflow} within ${input.timeoutMinutes} minutes.`,
          );
        found = await gh.findPushRun(input.repo, workflow, input.ref, startedAt);
        if (!found) await new Promise((r) => setTimeout(r, gh.kind === 'fake' ? 200 : 10_000));
      }
      gr = found;
      ctx.log('A push started the test deploy.');
    }
    await ctx.db
      .update(rehearsals)
      .set({ githubRunId: gr.id, githubRunUrl: gr.url })
      .where(eq(rehearsals.id, rec!.id));
    ctx.log(`GitHub run ${gr.id}: ${gr.url}`);
    let last = '';
    while (gr.status !== 'completed') {
      if (ctx.signal.aborted) await fail('Cancelled while waiting for the GitHub run.');
      if (Date.now() > deadline)
        await fail(`The GitHub run did not finish within ${input.timeoutMinutes} minutes.`);
      await new Promise((r) => setTimeout(r, gh.kind === 'fake' ? 200 : 5000));
      gr = await gh.getRun(input.repo, gr.id);
      if (gr.status !== last) ctx.log(`GitHub run ${gr.status}`);
      last = gr.status;
    }
    if (gr.conclusion !== 'success')
      await fail(
        `The test deploy workflow ended ${gr.conclusion ?? 'without a result'}: ${gr.url}`,
      );
    ctx.log('Workflow succeeded; checking the new server…');
    const r = await scriptResult(ctx, target, 'rehearsal-checks.sh', [
      input.baseDirectory,
      String(input.keepReleases),
      input.deployUser,
      input.webUser,
      input.database,
      input.phpExecutable,
      before.reloads ?? '0',
      newestBefore,
    ]);
    const labels: Record<string, string> = {
      current_newest: 'current points to the newest release',
      new_release: 'a new release was activated',
      fpm_reloaded: 'PHP-FPM reloaded (OPCache flushed)',
      release_count: 'release count within the limit',
      storage_perms: 'storage permissions',
      env_mode: '.env is 640',
      env_database: ".env uses the new server's database",
      deploy_group: 'deploy user in the web group',
    };
    const checks = Object.entries(r)
      .filter(([k]) => k.startsWith('check_'))
      .map(([k, v]) => ({ name: labels[k.slice(6)] ?? k.slice(6), passed: v === '1' }));
    if (r.passed !== '1')
      await fail(`Test deploy ${input.attempt} deployed, but some checks failed.`, checks);
    await ctx.db
      .update(rehearsals)
      .set({ status: 'passed', checks })
      .where(eq(rehearsals.id, rec!.id));
    await ctx.notify({
      event: 'rehearsal.result',
      title: `Test deploy ${input.attempt} passed`,
      body: `Release ${r.newest} is live on ${target.name}.`,
      link: `/migrations/${ctx.roles.migrationId}`,
      severity: 'info',
    });
    return {
      output: { githubRunId: gr.id, url: gr.url, passed: true, checks },
      changes: [`Test deploy ${input.attempt} deployed release ${r.newest} to ${target.name}`],
    };
  },
});

export const ciOperations: AnyOperation[] = [
  SET_CI_TARGET,
  FREEZE_DEPLOYS,
  UNFREEZE_DEPLOYS,
  DISPATCH_REHEARSAL,
];
