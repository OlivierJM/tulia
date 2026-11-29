/**
 * Laravel release-pipeline kit (Part G.6). Pure functions: given the app repository's files, produce
 * the proposed changes as change sets with unified diffs. Every edit is anchored on the exact text of
 * the original; if an anchor is missing the change set reports it instead of guessing.
 */

import {
  isRenamedRehearsal,
  REHEARSAL_MARKER,
  REHEARSAL_WORKFLOW,
  RENAMED_REHEARSAL_WORKFLOW,
} from '@tulia/shared';
import { createTwoFilesPatch } from 'diff';
import { type Document, isMap, isSeq, parseDocument, type YAMLMap } from 'yaml';

export const KIT_ID = 'laravel-release';
export const KIT_VERSION = '1.0.0';

export interface KitOptions {
  /** Workflow file of the normal deploy, e.g. .github/workflows/staging.yml. */
  deployWorkflow: string;
  /** Deploy job id in that workflow, e.g. deploy-staging. */
  deployJob: string;
  /** Prefix of the repository variables, e.g. STAGING → STAGING_HOST. */
  variablePrefix: string;
  /** Today's values, used to seed the variables so merging changes nothing. */
  current: { host: string; sshUser: string; baseDirectory: string; phpExecutable: string };
  /** The rehearsal target. */
  rehearsal: { baseDirectory: string; sshUser: string; phpExecutable: string };
  targetPhp: string;
  slackChannel?: string;
  /**
   * A non-default branch the changes go to. The test deploy workflow then also runs on pushes to it:
   * GitHub only starts a workflow on demand when the file is on the default branch.
   */
  branch?: string;
}

export interface FileChange {
  path: string;
  before: string | null;
  after: string;
}

export interface ChangeSet {
  id: 'pipeline' | 'php';
  title: string;
  body: string;
  files: FileChange[];
  warnings: string[];
  /** Repository variables the change set expects (name → seed value). */
  variables: Record<string, string>;
  patch: string;
}

const FLUSH_ORIGINAL = `# Try HTTP flush first
if curl "$app_url/$opcache_reset_script_file_name" --silent --show-error --fail --retry 5 --max-time 5 --retry-max-time 60; then
    has_flushed_opcache=true
else
    echo "⚠ HTTP flush failed. Using PHP CLI fallback..."
    php -r 'if(function_exists("opcache_reset")) opcache_reset(); echo "✅ OPCache reset via CLI\\n";'
    has_flushed_opcache=true
fi`;

const FLUSH_PATCHED = `# Reload PHP-FPM through the sudo allowlist when possible; fall back to the HTTP flush (Tulia kit).
# The FPM to reload is the one matching the deploy's PHP (php8.3 -> php8.3-fpm); a server can run
# several, and the sudo allowlist names only that one.
php_branch=$("$php_executable" -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;' 2>/dev/null)
fpm_service="php\${php_branch}-fpm"
if [[ -z "$php_branch" ]] || ! systemctl cat "$fpm_service" >/dev/null 2>&1; then
    fpm_service=$(systemctl list-units --type=service --no-legend 'php*-fpm.service' 2>/dev/null \\
      | awk '{sub(/\\.service$/,"",$1); print $1}' | head -n1)
fi
reloaded=false
if [[ -n "$fpm_service" ]]; then
    if reload_error=$(sudo -n systemctl reload "$fpm_service" 2>&1); then
        reloaded=true
    else
        echo "::warning::Could not reload $fpm_service: \${reload_error:-sudo refused}"
    fi
fi
if [[ "$reloaded" == true ]]; then
    echo "✅ Reloaded $fpm_service to flush OPCache."
    has_flushed_opcache=true
elif curl "$app_url/$opcache_reset_script_file_name" --silent --show-error --fail --retry 5 --max-time 5 --retry-max-time 60; then
    has_flushed_opcache=true
else
    echo "::warning::HTTP flush failed. A CLI reset does not flush PHP-FPM."
    "$php_executable" -r 'if(function_exists("opcache_reset")) opcache_reset();'
    has_flushed_opcache=true
fi`;

const UPLOADS_ORIGINAL = `# attempt to maintain the uploads directory before deleting the old release directory
cp -r "$previous_release_directory_path/public/uploads" "$current_directory_path/public/"

# update permission after copying the directory
chmod -R 777 "$current_directory_path/public/uploads/"`;

const UPLOADS_PATCHED = `# attempt to maintain the uploads directory before deleting the old release directory
# (Tulia kit: only when a previous release has uploads; a first deploy has none)
if [[ -n "\${previous_release_directory_path:-}" && -d "$previous_release_directory_path/public/uploads" ]]; then
    cp -r "$previous_release_directory_path/public/uploads" "$current_directory_path/public/"
    chmod -R 777 "$current_directory_path/public/uploads/"
fi`;

function replaceOnce(
  path: string,
  text: string,
  from: string,
  to: string,
  warnings: string[],
): string {
  if (text.includes(to)) return text; // already applied
  const i = text.indexOf(from);
  if (i < 0) {
    warnings.push(`${path} differs from the version the kit expects; apply this change by hand.`);
    return text;
  }
  return text.slice(0, i) + to + text.slice(i + from.length);
}

function stepWith(job: YAMLMap, name: string): YAMLMap | undefined {
  const steps = job.get('steps');
  if (!isSeq(steps)) return undefined;
  return steps.items.find((s): s is YAMLMap => isMap(s) && s.get('name') === name);
}

function deployWorkflowChanges(
  text: string,
  o: KitOptions,
  warnings: string[],
): { deploy: string; rehearsal: string } {
  const p = o.variablePrefix;
  const doc = parseDocument(text);
  const job = doc.getIn(['jobs', o.deployJob]);
  if (!isMap(job)) {
    warnings.push(
      `${o.deployWorkflow} has no job ${o.deployJob}; the variable and freeze changes were not applied.`,
    );
    return { deploy: text, rehearsal: '' };
  }
  job.set('concurrency', doc.createNode({ group: o.deployJob, 'cancel-in-progress': false }));
  const cond = String(job.get('if') ?? '');
  if (!cond.includes('DEPLOY_FROZEN'))
    job.set('if', `${cond ? `${cond} && ` : ''}vars.DEPLOY_FROZEN != 'true'`);
  const deploy = stepWith(job, 'Deploy');
  const env = deploy?.get('env');
  if (!isMap(env)) {
    warnings.push(
      `The Deploy step in ${o.deployWorkflow} was not found; move the server values to variables by hand.`,
    );
  } else {
    env.set('base_directory', `\${{ vars.${p}_BASE_DIR }}`);
    env.set('ssh_user', `\${{ vars.${p}_SSH_USER }}`);
    env.set('ssh_host', `\${{ vars.${p}_HOST }}`);
    env.set('php_executable', `\${{ vars.${p}_PHP }}`);
  }

  // The rehearsal workflow: same build, deploy to the rehearsal target, its own Slack message.
  const r = parseDocument(text) as Document;
  r.set('name', 'DEPLOY REHEARSAL');
  r.set(
    'on',
    r.createNode(
      o.branch
        ? { workflow_dispatch: null, push: { branches: [o.branch] } }
        : { workflow_dispatch: null },
    ),
  );
  const jobs = r.get('jobs') as YAMLMap;
  for (const pair of [...jobs.items]) {
    const id = String((pair.key as { value?: unknown })?.value ?? pair.key);
    if (id !== 'build' && id !== o.deployJob) jobs.delete(id);
  }
  const build = jobs.get('build');
  if (isMap(build)) {
    const php = stepWith(build, 'Setup PHP');
    const w = php?.get('with');
    if (isMap(w)) w.set('php-version', o.targetPhp);
    const slack = stepWith(build, 'Send update to slack')?.get('with');
    if (isMap(slack)) slack.set('status', 'Rehearsal build passed');
  }
  const rjob = jobs.get(o.deployJob);
  if (isMap(rjob)) {
    rjob.set('if', true);
    rjob.set(
      'concurrency',
      r.createNode({ group: 'deploy-rehearsal', 'cancel-in-progress': false }),
    );
    const rd = stepWith(rjob, 'Deploy');
    const renv = rd?.get('env');
    if (isMap(renv)) {
      for (const k of [...renv.items]) {
        const key = String((k.key as { value?: unknown })?.value ?? k.key);
        if (!['ssh_port'].includes(key)) renv.delete(key);
      }
      renv.set('base_directory', o.rehearsal.baseDirectory);
      renv.set('ssh_user', o.rehearsal.sshUser);
      renv.set('ssh_host', '${{ vars.REHEARSAL_HOST }}');
      renv.set('ssh_port', 22);
      renv.set('private_ssh_key', '${{ secrets.DEPLOY_SSH_KEY }}');
      renv.set('ssh_known_hosts', '${{ secrets.REHEARSAL_KNOWN_HOSTS }}');
      renv.set('php_executable', o.rehearsal.phpExecutable);
    }
    const slack = stepWith(rjob, 'Update in slack')?.get('with');
    if (isMap(slack)) slack.set('status', 'Rehearsal deploy to the new server finished');
    jobs.items = jobs.items.map((pair) => {
      const id = String((pair.key as { value?: unknown })?.value ?? pair.key);
      if (id === o.deployJob) (pair as { key: unknown }).key = r.createNode('deploy-rehearsal');
      return pair;
    });
  }
  return {
    deploy: doc.toString({ lineWidth: 0 }),
    rehearsal: `${REHEARSAL_MARKER}: deploys to the new server without touching production.\n${r.toString({ lineWidth: 0 })}`,
  };
}

function patchOf(files: FileChange[]): string {
  return files
    .filter((f) => f.before !== f.after)
    .map((f) =>
      createTwoFilesPatch(
        f.before === null ? '/dev/null' : `a/${f.path}`,
        `b/${f.path}`,
        f.before ?? '',
        f.after,
        '',
        '',
        { context: 3 },
      ),
    )
    .join('');
}

/**
 * Builds the kit's change sets from the repository files (path → content). Missing files are skipped
 * with a warning.
 */
export function generateKit(files: Record<string, string>, o: KitOptions): ChangeSet[] {
  const pipeWarnings: string[] = [];
  const pipeline: FileChange[] = [];
  const flushPath = '.github/deployment/hooks/flush-opcache.sh';
  const deployPath = '.github/deployment/deploy.sh';
  if (files[flushPath] !== undefined) {
    pipeline.push({
      path: flushPath,
      before: files[flushPath],
      after: replaceOnce(flushPath, files[flushPath], FLUSH_ORIGINAL, FLUSH_PATCHED, pipeWarnings),
    });
  } else pipeWarnings.push(`${flushPath} was not found.`);
  if (files[deployPath] !== undefined) {
    pipeline.push({
      path: deployPath,
      before: files[deployPath],
      after: replaceOnce(
        deployPath,
        files[deployPath],
        UPLOADS_ORIGINAL,
        UPLOADS_PATCHED,
        pipeWarnings,
      ),
    });
  } else pipeWarnings.push(`${deployPath} was not found.`);
  const renamedPath = `.github/workflows/${RENAMED_REHEARSAL_WORKFLOW}`;
  const renamed = isRenamedRehearsal(files[renamedPath]);
  const rehearsalPath = `.github/workflows/${REHEARSAL_WORKFLOW}`;
  const wf = files[o.deployWorkflow];
  if (wf !== undefined) {
    const { deploy, rehearsal } = deployWorkflowChanges(wf, o, pipeWarnings);
    pipeline.push({ path: o.deployWorkflow, before: wf, after: deploy });
    // A renamed test deploy workflow belongs to the repository now: neither replace nor re-add it.
    if (rehearsal && !renamed)
      pipeline.push({
        path: rehearsalPath,
        before: files[rehearsalPath] ?? null,
        after: rehearsal,
      });
  } else pipeWarnings.push(`${o.deployWorkflow} was not found.`);

  const p = o.variablePrefix;
  const variables = {
    [`${p}_HOST`]: o.current.host,
    [`${p}_SSH_USER`]: o.current.sshUser,
    [`${p}_BASE_DIR`]: o.current.baseDirectory,
    [`${p}_PHP`]: o.current.phpExecutable,
    DEPLOY_FROZEN: 'false',
  };

  const phpWarnings: string[] = [];
  const php: FileChange[] = [];
  for (const [path, content] of Object.entries(files)) {
    if (!/^\.github\/workflows\/.+\.ya?ml$/.test(path) || path === rehearsalPath) continue;
    const after = content.replace(/(php-version:\s*["']?)8\.1(["']?)/g, `$1${o.targetPhp}$2`);
    if (after !== content) php.push({ path, before: content, after });
    for (const m of after.matchAll(/php-version:\s*["']?([^"'\s]+)["']?/g))
      if (m[1] !== o.targetPhp && !m[1]?.startsWith('$'))
        phpWarnings.push(
          `${path} sets php-version ${m[1]}; change it to ${o.targetPhp} by hand or its builds fail once composer.json requires ${o.targetPhp}.`,
        );
  }
  if (files['composer.json'] !== undefined) {
    const before = files['composer.json'];
    const after = before.replace(
      /("platform"\s*:\s*\{[^}]*"php"\s*:\s*")8\.1(?:\.\d+)?(")/,
      `$1${o.targetPhp}$2`,
    );
    if (after === before)
      phpWarnings.push(
        'composer.json has no config.platform.php 8.1 entry; nothing to change there.',
      );
    else php.push({ path: 'composer.json', before, after });
  } else phpWarnings.push('composer.json was not provided; raise config.platform.php by hand.');

  return [
    {
      id: 'pipeline',
      title: 'Prepare the deploy pipeline for the new server (Tulia)',
      body: [
        'Changes proposed by Tulia for the move to the new server. They keep working against the current server.',
        '',
        '- flush-opcache.sh reloads PHP-FPM through the sudo allowlist before the HTTP flush.',
        '- deploy.sh copies public/uploads only when a previous release has it.',
        renamed
          ? `- ${RENAMED_REHEARSAL_WORKFLOW}, the renamed test deploy workflow, is left as it is.`
          : `- ${REHEARSAL_WORKFLOW} deploys to the new server on demand.`,
        `- The deploy job reads ${p}_HOST, ${p}_SSH_USER, ${p}_BASE_DIR and ${p}_PHP from repository variables (seeded with today's values) and pauses while DEPLOY_FROZEN is true.`,
      ].join('\n'),
      files: pipeline,
      warnings: pipeWarnings,
      variables,
      patch: patchOf(pipeline),
    },
    {
      id: 'php',
      title: `Move CI to PHP ${o.targetPhp} (Tulia; merge when the new server is ready)`,
      body: `Moves CI to PHP ${o.targetPhp} and raises config.platform.php to match. Merge only when the new server is ready: the current server stays on PHP 8.1.`,
      files: php,
      warnings: phpWarnings,
      variables: {},
      patch: patchOf(php),
    },
  ];
}
