/**
 * CI integration (Part F 7.2, G.9): pointing the app's GitHub Actions deploy at a server, rehearsals
 * and freezing deploys. Secret values (deploy key) are read in memory and never logged.
 */
import { migrations, rehearsals, runs, sshKeys } from '@keelson/db';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { loadScript } from '../scripts';
import { knownHostsLine } from './host-key';
import { results } from './results';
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
    "Updates the app repository's deploy variables (host, SSH user, base directory, PHP binary) and the deploy key and known_hosts secrets through the GitHub API. For production it keeps the previous values so rollback can restore them; for rehearsals it only sets the REHEARSAL_* values.",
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
    if (!target) throw new Error('SET_CI_TARGET needs the target server.');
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
      if (!source) throw new Error('Rollback needs the source server.');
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
    title: frozen ? 'Freeze deploys' : 'Unfreeze deploys',
    description: frozen
      ? 'Sets the repository variable DEPLOY_FROZEN to true; the kit makes the deploy job skip while it is set, so nothing ships during cutover.'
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
        changes: [`Deploys ${frozen ? 'frozen' : 'unfrozen'} for ${input.repo}`],
      };
    },
  });
}

export const FREEZE_DEPLOYS = freezeOp('FREEZE_DEPLOYS', true);
export const UNFREEZE_DEPLOYS = freezeOp('UNFREEZE_DEPLOYS', false);

async function scriptResult(ctx: OpContext, server: ServerRow, script: string, args: string[]) {
  const { executor, target } = await ctx.connect(server);
  const res = await executor.exec(target, {
    script: loadScript(script).content,
    args,
    timeoutMs: 300_000,
    sudo: true,
    signal: ctx.signal,
    onOutput: (c) => ctx.log(c),
  });
  if (res.code !== 0) throw new Error(res.stderr.trim() || `${script} failed`);
  return results(res.stdout);
}

export const DISPATCH_REHEARSAL = defineOperation({
  id: 'DISPATCH_REHEARSAL',
  title: 'Rehearse a deploy',
  description:
    "Dispatches the app's rehearsal workflow, follows the GitHub run, then checks the target: current points to the new release, PHP-FPM was reloaded, the release count, permissions, and that the .env database is the target's. Two passes on the current plan version unlock cutover.",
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
    if (!target) throw new Error('DISPATCH_REHEARSAL needs the target server.');
    const gh = await ctx.github();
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
        title: `Rehearsal ${input.attempt} failed`,
        body: why,
        link: `/migrations/${ctx.roles.migrationId}`,
        severity: 'warning',
      });
      throw new Error(why);
    };
    ctx.log(
      `Dispatching ${input.workflow} on ${input.repo}@${input.ref} (rehearsal ${input.attempt})…`,
    );
    let gr = await gh.dispatchWorkflow(input.repo, input.workflow, input.ref, {});
    await ctx.db
      .update(rehearsals)
      .set({ githubRunId: gr.id, githubRunUrl: gr.url })
      .where(eq(rehearsals.id, rec!.id));
    ctx.log(`GitHub run ${gr.id}: ${gr.url}`);
    const deadline = Date.now() + input.timeoutMinutes * 60_000;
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
      await fail(`The rehearsal workflow ended ${gr.conclusion ?? 'without a result'}: ${gr.url}`);
    ctx.log('Workflow succeeded; checking the target…');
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
      env_database: ".env uses the target's database",
      deploy_group: 'deploy user in the web group',
    };
    const checks = Object.entries(r)
      .filter(([k]) => k.startsWith('check_'))
      .map(([k, v]) => ({ name: labels[k.slice(6)] ?? k.slice(6), passed: v === '1' }));
    if (r.passed !== '1')
      await fail(`Rehearsal ${input.attempt} deployed, but some checks failed.`, checks);
    await ctx.db
      .update(rehearsals)
      .set({ status: 'passed', checks })
      .where(eq(rehearsals.id, rec!.id));
    await ctx.notify({
      event: 'rehearsal.result',
      title: `Rehearsal ${input.attempt} passed`,
      body: `Release ${r.newest} is live on ${target.name}.`,
      link: `/migrations/${ctx.roles.migrationId}`,
      severity: 'info',
    });
    return {
      output: { githubRunId: gr.id, url: gr.url, passed: true, checks },
      changes: [`Rehearsal ${input.attempt} deployed release ${r.newest} to ${target.name}`],
    };
  },
});

export const ciOperations: AnyOperation[] = [
  SET_CI_TARGET,
  FREEZE_DEPLOYS,
  UNFREEZE_DEPLOYS,
  DISPATCH_REHEARSAL,
];
