import {
  isRenamedRehearsal,
  REHEARSAL_WORKFLOW,
  RENAMED_REHEARSAL_WORKFLOW,
  sshHostVariable,
} from '@tulia/shared';

interface RepoReader {
  getFile(repo: string, path: string, ref?: string): Promise<string | null>;
  getVariable(repo: string, name: string): Promise<string | null>;
}

/**
 * The workflow file to run for a test deploy. A repository may have renamed the kit's workflow to
 * deploy-staging.yml. That one can read the normal deploy's host variable, which points at the old
 * server until go-live, so it only runs when that variable is the new server's address.
 */
export async function resolveRehearsalWorkflow(
  gh: RepoReader,
  repo: string,
  workflow: string,
  ref: string,
  targetAddress: string,
): Promise<string> {
  if (workflow !== REHEARSAL_WORKFLOW) return workflow;
  const read = (name: string) => gh.getFile(repo, `.github/workflows/${name}`, ref);
  if ((await read(REHEARSAL_WORKFLOW)) !== null) return workflow;
  const renamed = await read(RENAMED_REHEARSAL_WORKFLOW);
  if (renamed === null || !isRenamedRehearsal(renamed)) return workflow;
  const variable = sshHostVariable(renamed);
  const host = variable ? await gh.getVariable(repo, variable) : null;
  if (host !== targetAddress)
    throw new Error(
      `${RENAMED_REHEARSAL_WORKFLOW} deploys to ${variable ? `${variable} (${host ?? 'not set'})` : 'a host Tulia cannot read'}, not to the new server (${targetAddress}). The test deploy was not started.`,
    );
  return RENAMED_REHEARSAL_WORKFLOW;
}
