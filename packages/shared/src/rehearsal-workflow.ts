/** The test deploy workflow the laravel-release kit writes, and the name a repository may give it. */
export const REHEARSAL_WORKFLOW = 'deploy-rehearsal.yml';
export const RENAMED_REHEARSAL_WORKFLOW = 'deploy-staging.yml';
export const REHEARSAL_MARKER = '# Added by the Tulia laravel-release kit';

/**
 * Whether a file is the kit's workflow under its new name. The name alone is not enough: a repository
 * may have a deploy-staging.yml of its own, which Tulia must neither run nor replace.
 */
export function isRenamedRehearsal(content: string | null | undefined): boolean {
  return content?.startsWith(REHEARSAL_MARKER) ?? false;
}

/** The repository variable a workflow reads its SSH host from, or null. */
export function sshHostVariable(content: string): string | null {
  return /^\s*ssh_host:\s*["']?\$\{\{\s*vars\.(\w+)\s*\}\}/m.exec(content)?.[1] ?? null;
}
