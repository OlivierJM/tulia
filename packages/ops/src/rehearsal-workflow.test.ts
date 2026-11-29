import { FakeGitHub } from '@tulia/integrations';
import { REHEARSAL_MARKER } from '@tulia/shared';
import { describe, expect, it } from 'vitest';
import { resolveRehearsalWorkflow } from './catalog/rehearsal-workflow';

const REPO = 'acme/app';
const renamed = `${REHEARSAL_MARKER}: x\njobs:\n  d:\n    env:\n      ssh_host: \${{ vars.STAGING_HOST }}\n`;

function resolve(files: Record<string, string>, host = '10.0.0.2') {
  const gh = new FakeGitHub();
  const repo = gh.addRepo(REPO, [], { STAGING_HOST: host });
  for (const [name, text] of Object.entries(files))
    repo.files.set(`.github/workflows/${name}`, text);
  return resolveRehearsalWorkflow(gh, REPO, 'deploy-rehearsal.yml', 'main', '10.0.0.2');
}

describe('resolveRehearsalWorkflow', () => {
  it('uses the renamed workflow when it deploys to the new server', async () => {
    expect(await resolve({ 'deploy-staging.yml': renamed })).toBe('deploy-staging.yml');
  });
  it('prefers deploy-rehearsal.yml', async () => {
    expect(await resolve({ 'deploy-staging.yml': renamed, 'deploy-rehearsal.yml': 'x' })).toBe(
      'deploy-rehearsal.yml',
    );
  });
  it("ignores a repository's own deploy-staging.yml", async () => {
    expect(
      await resolve({ 'deploy-staging.yml': renamed.replace(REHEARSAL_MARKER, '# ours') }),
    ).toBe('deploy-rehearsal.yml');
  });
  it('refuses to deploy to a server that is not the new one', async () => {
    await expect(resolve({ 'deploy-staging.yml': renamed }, '10.0.0.1')).rejects.toThrow(
      'STAGING_HOST (10.0.0.1), not to the new server (10.0.0.2)',
    );
  });
  it('refuses when the host cannot be read', async () => {
    await expect(resolve({ 'deploy-staging.yml': REHEARSAL_MARKER })).rejects.toThrow(
      'cannot read',
    );
  });
});
