import { describe, expect, it } from 'vitest';
import { upstreamError } from './upstream-errors';

const gh = (status: number, message: string, headers: Record<string, string> = {}) => ({
  name: 'HttpError',
  status,
  message,
  request: { url: 'https://api.github.com/repos/o/r/actions/variables' },
  response: { headers, data: { message } },
});

describe('upstreamError', () => {
  it('names the missing GitHub permission from the response header', () => {
    const r = upstreamError(
      gh(403, 'Resource not accessible by personal access token', {
        'x-accepted-github-permissions': 'actions_variables=write',
      }),
    );
    expect(r?.code).toBe('github_forbidden');
    expect(r?.message).toContain('Variables: Read and write');
    expect(r?.message).toContain('Resource not accessible by personal access token');
  });

  it('asks for Workflows when GitHub refuses a workflow file', () => {
    const r = upstreamError(
      gh(
        403,
        'refusing to allow a Personal Access Token to create or update workflow `.github/workflows/staging.yml` without `workflow` scope',
      ),
    );
    expect(r?.message).toContain('Workflows: Read and write');
  });

  it('reports an expired token and rate limits', () => {
    expect(upstreamError(gh(401, 'Bad credentials'))?.code).toBe('github_unauthorized');
    expect(
      upstreamError(gh(403, 'API rate limit exceeded', { 'x-ratelimit-remaining': '0' }))?.status,
    ).toBe(429);
  });

  it('explains AWS access denied', () => {
    const r = upstreamError({
      name: 'AccessDeniedException',
      message: 'User is not authorized to perform: lightsail:GetBundles',
      $metadata: { httpStatusCode: 403 },
      $fault: 'client',
    });
    expect(r?.code).toBe('aws_access_denied');
    expect(r?.message).toContain('lightsail:GetBundles');
  });

  it('leaves other errors alone', () => {
    expect(upstreamError(new Error('boom'))).toBeNull();
    expect(upstreamError({ status: 403, message: 'x' })).toBeNull();
  });
});
