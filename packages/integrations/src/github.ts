/**
 * GitHub integration: repository variables and Actions secrets, workflow dispatch and run status,
 * enabling/disabling workflows, and pull requests for the release-pipeline kit.
 * `FakeGitHub` runs entirely in memory; runs succeed or fail on command (Part E.9).
 */
import { Octokit } from '@octokit/rest';
import sodium from 'libsodium-wrappers';

export interface WorkflowRun {
  id: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: 'success' | 'failure' | 'cancelled' | null;
  url: string;
  createdAt: string;
}

export interface PullRequestFile {
  path: string;
  content: string;
}

export interface GitHubClient {
  readonly kind: 'github' | 'fake';
  listRepos(): Promise<{ fullName: string; private: boolean; defaultBranch: string }[]>;
  /** File content at the default branch (or ref), or null when it does not exist. */
  getFile(repo: string, path: string, ref?: string): Promise<string | null>;
  /** Paths of the files directly inside `dir` (empty when it does not exist). */
  listFiles(repo: string, dir: string, ref?: string): Promise<string[]>;
  getVariable(repo: string, name: string): Promise<string | null>;
  setVariable(repo: string, name: string, value: string): Promise<void>;
  hasSecret(repo: string, name: string): Promise<boolean>;
  setSecret(repo: string, name: string, value: string): Promise<void>;
  dispatchWorkflow(
    repo: string,
    workflowFile: string,
    ref: string,
    inputs?: Record<string, string>,
  ): Promise<WorkflowRun>;
  getRun(repo: string, runId: string): Promise<WorkflowRun>;
  /**
   * The newest run of a workflow started by a push to `branch` since `since` (ISO time), or null.
   * Used when GitHub will not start the workflow on demand (not on the default branch).
   */
  findPushRun(
    repo: string,
    workflowFile: string,
    branch: string,
    since: string,
  ): Promise<WorkflowRun | null>;
  setWorkflowEnabled(repo: string, workflowFile: string, enabled: boolean): Promise<void>;
  createPullRequest(
    repo: string,
    input: { title: string; body: string; branch: string; base?: string; files: PullRequestFile[] },
  ): Promise<{ number: number; url: string }>;
}

/** Fine-grained token permissions shown in the wizard (Part C.2 #3). */
export const githubTokenPermissions = [
  {
    permission: 'Actions',
    access: 'Read and write',
    why: 'Dispatch test deploys and enable or disable the deploy workflow.',
  },
  {
    permission: 'Variables',
    access: 'Read and write',
    why: 'Point the deploy at the new server (host, user, directory).',
  },
  {
    permission: 'Secrets',
    access: 'Read and write',
    why: 'Store the deploy key and known_hosts line for the new server.',
  },
  {
    permission: 'Pull requests',
    access: 'Read and write',
    why: 'Open the release-pipeline kit pull request.',
  },
  {
    permission: 'Contents',
    access: 'Read and write',
    why: 'Push the kit branch for that pull request.',
  },
  {
    permission: 'Workflows',
    access: 'Read and write',
    why: 'The kit pull request changes files in .github/workflows; GitHub refuses that without it.',
  },
];

// ------------------------------------------------------------------ fake

export interface FakeRepo {
  fullName: string;
  defaultBranch: string;
  variables: Map<string, string>;
  /** The fake keeps secret values so tests can assert what was set; the real API never returns them. */
  secrets: Map<string, string>;
  workflows: Map<string, { enabled: boolean }>;
  runs: Map<string, WorkflowRun & { workflow: string; inputs: Record<string, string> }>;
  pullRequests: { number: number; title: string; branch: string; files: PullRequestFile[] }[];
  files: Map<string, string>;
}

export type FakeRunHandler = (ctx: {
  repo: FakeRepo;
  workflow: string;
  inputs: Record<string, string>;
}) => Promise<'success' | 'failure'>;

export class FakeGitHub implements GitHubClient {
  readonly kind = 'fake' as const;
  readonly repos = new Map<string, FakeRepo>();
  /** Outcome for the next dispatched runs (default success). */
  nextOutcome: 'success' | 'failure' = 'success';
  /** Optional handler that actually performs the run (container tests run the real deploy scripts). */
  onDispatch: FakeRunHandler | undefined;
  /** Like GitHub: refuse on-demand runs on any ref but the default branch (404). */
  dispatchOnlyOnDefaultBranch = false;
  /** Runs started by pushes, as findPushRun sees them. */
  readonly pushRuns: (WorkflowRun & { repo: string; workflow: string; branch: string })[] = [];
  private runCounter = 1000;

  addRepo(
    fullName: string,
    workflows: string[] = ['staging.yml'],
    variables: Record<string, string> = {},
  ): FakeRepo {
    const repo: FakeRepo = {
      fullName,
      defaultBranch: 'main',
      variables: new Map(Object.entries(variables)),
      secrets: new Map(),
      workflows: new Map(workflows.map((w) => [w, { enabled: true }])),
      runs: new Map(),
      pullRequests: [],
      files: new Map(),
    };
    this.repos.set(fullName, repo);
    return repo;
  }

  private repo(name: string): FakeRepo {
    const r = this.repos.get(name);
    if (!r) throw new Error(`Repository ${name} not found or the token cannot see it`);
    return r;
  }

  async listRepos() {
    return [...this.repos.values()].map((r) => ({
      fullName: r.fullName,
      private: true,
      defaultBranch: r.defaultBranch,
    }));
  }
  async getFile(repo: string, path: string) {
    return this.repo(repo).files.get(path) ?? null;
  }
  async listFiles(repo: string, dir: string) {
    const prefix = `${dir.replace(/\/$/, '')}/`;
    return [...this.repo(repo).files.keys()].filter(
      (p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'),
    );
  }
  async getVariable(repo: string, name: string) {
    return this.repo(repo).variables.get(name) ?? null;
  }
  async setVariable(repo: string, name: string, value: string) {
    this.repo(repo).variables.set(name, value);
  }
  async hasSecret(repo: string, name: string) {
    return this.repo(repo).secrets.has(name);
  }
  async setSecret(repo: string, name: string, value: string) {
    this.repo(repo).secrets.set(name, value);
  }
  async dispatchWorkflow(
    repo: string,
    workflowFile: string,
    ref: string,
    inputs: Record<string, string> = {},
  ) {
    const r = this.repo(repo);
    if (this.dispatchOnlyOnDefaultBranch && ref !== r.defaultBranch)
      throw Object.assign(new Error('Not Found'), {
        status: 404,
        request: {
          url: `https://api.github.com/repos/${repo}/actions/workflows/${workflowFile}/dispatches`,
        },
      });
    const wf = r.workflows.get(workflowFile);
    if (!wf) throw new Error(`Workflow ${workflowFile} not found in ${repo}`);
    if (!wf.enabled) throw new Error(`Workflow ${workflowFile} is disabled`);
    const id = String(this.runCounter++);
    const run = {
      id,
      status: 'in_progress' as WorkflowRun['status'],
      conclusion: null as WorkflowRun['conclusion'],
      url: `https://github.com/${repo}/actions/runs/${id}`,
      createdAt: new Date().toISOString(),
      workflow: workflowFile,
      inputs,
    };
    r.runs.set(id, run);
    const outcome = this.onDispatch
      ? this.onDispatch({ repo: r, workflow: workflowFile, inputs })
      : Promise.resolve(this.nextOutcome);
    outcome
      .catch(() => 'failure' as const)
      .then((result) => {
        run.status = 'completed';
        run.conclusion = result;
      });
    return { ...run };
  }
  /** Simulates a push to `branch` that starts `workflowFile`, completing with `outcome`. */
  simulatePush(
    repo: string,
    workflowFile: string,
    branch: string,
    outcome: 'success' | 'failure' = 'success',
  ): WorkflowRun {
    const id = String(this.runCounter++);
    const run = {
      id,
      status: 'completed' as WorkflowRun['status'],
      conclusion: outcome as WorkflowRun['conclusion'],
      url: `https://github.com/${repo}/actions/runs/${id}`,
      createdAt: new Date().toISOString(),
      repo,
      workflow: workflowFile,
      branch,
    };
    this.pushRuns.push(run);
    return run;
  }
  async findPushRun(repo: string, workflowFile: string, branch: string, since: string) {
    const run = this.pushRuns
      .filter(
        (r) =>
          r.repo === repo &&
          r.workflow === workflowFile &&
          r.branch === branch &&
          r.createdAt >= since,
      )
      .at(-1);
    return run
      ? {
          id: run.id,
          status: run.status,
          conclusion: run.conclusion,
          url: run.url,
          createdAt: run.createdAt,
        }
      : null;
  }
  async getRun(repo: string, runId: string) {
    const run = this.repo(repo).runs.get(runId) ?? this.pushRuns.find((r) => r.id === runId);
    if (!run) throw new Error(`Run ${runId} not found`);
    return {
      id: run.id,
      status: run.status,
      conclusion: run.conclusion,
      url: run.url,
      createdAt: run.createdAt,
    };
  }
  async setWorkflowEnabled(repo: string, workflowFile: string, enabled: boolean) {
    const wf = this.repo(repo).workflows.get(workflowFile);
    if (!wf) throw new Error(`Workflow ${workflowFile} not found in ${repo}`);
    wf.enabled = enabled;
  }
  async createPullRequest(
    repo: string,
    input: { title: string; body: string; branch: string; files: PullRequestFile[] },
  ) {
    const r = this.repo(repo);
    const number = r.pullRequests.length + 1;
    r.pullRequests.push({ number, title: input.title, branch: input.branch, files: input.files });
    return { number, url: `https://github.com/${repo}/pull/${number}` };
  }
}

// ------------------------------------------------------------------ real GitHub

export class OctokitGitHubClient implements GitHubClient {
  readonly kind = 'github' as const;
  private readonly octokit: Octokit;
  constructor(token: string) {
    this.octokit = new Octokit({ auth: token, userAgent: 'tulia' });
  }

  private split(repo: string) {
    const [owner, name] = repo.split('/');
    if (!owner || !name) throw new Error(`Invalid repository name ${repo}`);
    return { owner, repo: name };
  }

  async listRepos() {
    const repos = await this.octokit.paginate(this.octokit.repos.listForAuthenticatedUser, {
      per_page: 100,
    });
    return repos.map((r) => ({
      fullName: r.full_name,
      private: r.private,
      defaultBranch: r.default_branch,
    }));
  }
  async getFile(repo: string, path: string, ref?: string) {
    try {
      const res = await this.octokit.repos.getContent({
        ...this.split(repo),
        path,
        ...(ref ? { ref } : {}),
      });
      const data = res.data as { content?: string; encoding?: string };
      return data.content
        ? Buffer.from(data.content, (data.encoding as BufferEncoding) ?? 'base64').toString('utf8')
        : null;
    } catch {
      return null;
    }
  }
  async listFiles(repo: string, dir: string, ref?: string) {
    try {
      const res = await this.octokit.repos.getContent({
        ...this.split(repo),
        path: dir,
        ...(ref ? { ref } : {}),
      });
      return Array.isArray(res.data)
        ? res.data.filter((e) => e.type === 'file').map((e) => e.path)
        : [];
    } catch {
      return [];
    }
  }
  async getVariable(repo: string, name: string) {
    try {
      const res = await this.octokit.actions.getRepoVariable({ ...this.split(repo), name });
      return res.data.value;
    } catch {
      return null;
    }
  }
  async setVariable(repo: string, name: string, value: string) {
    const r = this.split(repo);
    try {
      await this.octokit.actions.updateRepoVariable({ ...r, name, value });
    } catch {
      await this.octokit.actions.createRepoVariable({ ...r, name, value });
    }
  }
  async hasSecret(repo: string, name: string) {
    try {
      await this.octokit.actions.getRepoSecret({ ...this.split(repo), secret_name: name });
      return true;
    } catch {
      return false;
    }
  }
  async setSecret(repo: string, name: string, value: string) {
    const r = this.split(repo);
    const { data: key } = await this.octokit.actions.getRepoPublicKey(r);
    const encrypted = await sealForGitHub(key.key, value);
    await this.octokit.actions.createOrUpdateRepoSecret({
      ...r,
      secret_name: name,
      encrypted_value: encrypted,
      key_id: key.key_id,
    });
  }
  async dispatchWorkflow(
    repo: string,
    workflowFile: string,
    ref: string,
    inputs: Record<string, string> = {},
  ) {
    const r = this.split(repo);
    const since = new Date(Date.now() - 5000).toISOString();
    await this.octokit.actions.createWorkflowDispatch({
      ...r,
      workflow_id: workflowFile,
      ref,
      inputs,
    });
    for (let i = 0; i < 30; i++) {
      const { data } = await this.octokit.actions.listWorkflowRuns({
        ...r,
        workflow_id: workflowFile,
        event: 'workflow_dispatch',
        created: `>=${since}`,
        per_page: 5,
      });
      const run = data.workflow_runs[0];
      if (run) return this.mapRun(run);
      await new Promise((res) => setTimeout(res, 2000));
    }
    throw new Error('The dispatched run did not appear within 60 seconds');
  }
  async findPushRun(repo: string, workflowFile: string, branch: string, since: string) {
    const { data } = await this.octokit.actions.listWorkflowRunsForRepo({
      ...this.split(repo),
      branch,
      event: 'push',
      created: `>=${since}`,
      per_page: 20,
    });
    const run = data.workflow_runs.find((x) => x.path?.split('@')[0]?.endsWith(`/${workflowFile}`));
    return run ? this.mapRun(run) : null;
  }
  // biome-ignore lint/suspicious/noExplicitAny: Octokit run shape
  private mapRun(run: any): WorkflowRun {
    return {
      id: String(run.id),
      status:
        run.status === 'completed'
          ? 'completed'
          : run.status === 'queued'
            ? 'queued'
            : 'in_progress',
      conclusion:
        run.conclusion === 'success'
          ? 'success'
          : run.conclusion === 'cancelled'
            ? 'cancelled'
            : run.conclusion
              ? 'failure'
              : null,
      url: run.html_url,
      createdAt: run.created_at,
    };
  }
  async getRun(repo: string, runId: string) {
    const { data } = await this.octokit.actions.getWorkflowRun({
      ...this.split(repo),
      run_id: Number(runId),
    });
    return this.mapRun(data);
  }
  async setWorkflowEnabled(repo: string, workflowFile: string, enabled: boolean) {
    const r = { ...this.split(repo), workflow_id: workflowFile };
    if (enabled) await this.octokit.actions.enableWorkflow(r);
    else await this.octokit.actions.disableWorkflow(r);
  }
  async createPullRequest(
    repo: string,
    input: { title: string; body: string; branch: string; base?: string; files: PullRequestFile[] },
  ) {
    const r = this.split(repo);
    const base = input.base ?? (await this.octokit.repos.get(r)).data.default_branch;
    const { data: baseRef } = await this.octokit.git.getRef({ ...r, ref: `heads/${base}` });
    const { data: baseCommit } = await this.octokit.git.getCommit({
      ...r,
      commit_sha: baseRef.object.sha,
    });
    const { data: tree } = await this.octokit.git.createTree({
      ...r,
      base_tree: baseCommit.tree.sha,
      tree: input.files.map((f) => ({
        path: f.path,
        mode: '100644',
        type: 'blob',
        content: f.content,
      })),
    });
    const { data: commit } = await this.octokit.git.createCommit({
      ...r,
      message: input.title,
      tree: tree.sha,
      parents: [baseCommit.sha],
    });
    await this.octokit.git.createRef({ ...r, ref: `refs/heads/${input.branch}`, sha: commit.sha });
    const { data: pr } = await this.octokit.pulls.create({
      ...r,
      title: input.title,
      body: input.body,
      head: input.branch,
      base,
    });
    return { number: pr.number, url: pr.html_url };
  }
}

/** Encrypts a value for GitHub Actions secrets (libsodium sealed box with the repo public key). */
export async function sealForGitHub(publicKeyB64: string, value: string): Promise<string> {
  await sodium.ready;
  const key = sodium.from_base64(publicKeyB64, sodium.base64_variants.ORIGINAL);
  const sealed = sodium.crypto_box_seal(sodium.from_string(value), key);
  return sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL);
}
