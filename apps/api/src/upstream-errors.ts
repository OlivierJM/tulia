/**
 * Turns errors from GitHub (Octokit) and AWS (SDK v3) into messages that say what the service refused
 * and how to fix it, instead of a generic server error. Token values never appear in these messages.
 */

/** GitHub's permission keys (x-accepted-github-permissions) as named on the fine-grained token page. */
const githubPermissionNames: Record<string, string> = {
  actions: 'Actions',
  actions_variables: 'Variables',
  secrets: 'Secrets',
  contents: 'Contents',
  pull_requests: 'Pull requests',
  workflows: 'Workflows',
  metadata: 'Metadata',
};

export interface UpstreamError {
  status: number;
  code: string;
  message: string;
}

function githubPermissions(header: string | undefined): string[] {
  if (!header) return [];
  // e.g. "actions_variables=write" or "contents=write; workflows=write"
  return header
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const [key, level] = p.split('=');
      const name = githubPermissionNames[key ?? ''] ?? key;
      return `${name}: ${level === 'write' ? 'Read and write' : 'Read-only'}`;
    });
}

export function upstreamError(err: unknown): UpstreamError | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as {
    name?: string;
    status?: number;
    message?: string;
    request?: { url?: string };
    response?: { headers?: Record<string, string>; data?: { message?: string } };
    $metadata?: { httpStatusCode?: number };
    $fault?: string;
  };

  // Octokit RequestError / HttpError
  if (typeof e.status === 'number' && e.request?.url?.includes('api.github.com')) {
    const ghMessage = e.response?.data?.message ?? e.message ?? '';
    if (e.status === 401)
      return {
        status: 502,
        code: 'github_unauthorized',
        message:
          'GitHub rejected the token (expired or revoked). Save a new one in Settings → Connections → GitHub.',
      };
    if (e.status === 403 || e.status === 404) {
      const needed = githubPermissions(e.response?.headers?.['x-accepted-github-permissions']);
      const ratelimited = e.response?.headers?.['x-ratelimit-remaining'] === '0';
      if (ratelimited)
        return {
          status: 429,
          code: 'github_rate_limited',
          message: 'GitHub rate limit reached. Try again in a few minutes.',
        };
      if (/workflow/i.test(ghMessage)) needed.push('Workflows: Read and write');
      return {
        status: 502,
        code: 'github_forbidden',
        message: `GitHub refused the request: ${ghMessage || `HTTP ${e.status}`}. ${
          needed.length
            ? `The token needs ${[...new Set(needed)].join(', ')}`
            : 'The token is missing a permission or does not include this repository'
        }. Update the token's permissions on GitHub (Settings → Developer settings → Fine-grained tokens), or save a new token in Settings → Connections → GitHub, then try again.`,
      };
    }
    if (e.status === 422)
      return {
        status: 409,
        code: 'github_rejected',
        message: `GitHub rejected the change: ${ghMessage}`,
      };
    if (e.status >= 500)
      return {
        status: 502,
        code: 'github_unavailable',
        message: `GitHub is not responding (HTTP ${e.status}). Try again in a few minutes.`,
      };
  }

  // AWS SDK v3 service exceptions
  if (e.$metadata && typeof e.name === 'string') {
    if (/AccessDenied|UnauthorizedOperation|NotAuthorized/i.test(e.name))
      return {
        status: 502,
        code: 'aws_access_denied',
        message: `AWS refused the request: ${e.message}. Check that the IAM user has the policy shown in Settings → Connections → AWS.`,
      };
    if (
      /UnrecognizedClient|InvalidClientTokenId|InvalidSignature|SignatureDoesNotMatch/i.test(e.name)
    )
      return {
        status: 502,
        code: 'aws_bad_credentials',
        message:
          'AWS did not accept the access key. Save a new key in Settings → Connections → AWS.',
      };
    if (e.$fault === 'client')
      return {
        status: 409,
        code: 'aws_rejected',
        message: `AWS rejected the request: ${e.message}`,
      };
    return {
      status: 502,
      code: 'aws_unavailable',
      message: `AWS returned an error: ${e.message}. Try again in a few minutes.`,
    };
  }
  return null;
}
