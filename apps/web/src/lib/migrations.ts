import { useQuery } from '@tanstack/react-query';
import type { Finding, PlanStep, Stage, Tier } from '@tulia/shared';
import { api } from './api';
import type { RunSummary } from './runs';

export interface MigrationSummary {
  id: string;
  name: string;
  stage: Stage | 'done';
  status: string;
  progress: { index: number; total: number };
  sourceName: string | null;
  targetName: string | null;
  pendingApprovals: number;
  createdAt: string;
}

export interface Approval {
  id: string;
  planId: string;
  planVersion: number;
  stepKey: string | null;
  operationId: string | null;
  serverId: string | null;
  tier: Tier;
  decision: 'pending' | 'approved' | 'rejected';
  comment: string | null;
  requestedBy: string | null;
  decidedBy: string | null;
  decidedByName?: string | null;
  decidedAt: string | null;
  expiresAt: string;
  expired: boolean;
  invalidated: boolean;
  invalidatedReason: string | null;
  consumed: boolean;
}

export interface InboxApproval extends Approval {
  /** Null for a server action (a one-step plan on one server, outside any migration). */
  migrationId: string | null;
  migrationName: string | null;
  /** The server a server action belongs to. */
  planServerId: string | null;
  serverName: string | null;
  step: PlanStep | null;
  /** For a go-live or rollback group approval: the steps it covers. */
  groupSteps: Pick<PlanStep, 'key' | 'title' | 'server' | 'why'>[] | null;
  planSummary: {
    additiveSteps: Pick<PlanStep, 'key' | 'title' | 'stage' | 'server' | 'why'>[];
    totalSteps: number;
  } | null;
  undo: string;
  blockingFindings: { id: string; title: string }[];
}

export interface MigrationDetail {
  id: string;
  name: string;
  stage: Stage | 'done';
  status: string;
  kit: string;
  draft: Record<string, unknown>;
  signedOffAt: string | null;
  /** `optional` items are shown but do not block go-live. */
  preflight: { key: string; label: string; ok: boolean; optional?: boolean; detail: string }[];
  rollbackWrites: { newWrites: boolean | null; changedTables: string[]; at: string } | null;
  /** The old/new server comparison (COMPARE_SERVERS), with its acceptance if any. */
  serverComparison: {
    at: string;
    /** Plan version of the run that produced the report; null if unknown. */
    planVersion: number | null;
    sourceName: string;
    targetName: string;
    checked: { paths: number; tables: number; envKeys: number };
    differences: {
      kind: 'http' | 'database' | 'files' | 'env';
      item: string;
      source: string;
      target: string;
      blocking: boolean;
      note: string;
    }[];
    blocking: number;
    accepted: { name: string; at: string; note: string | null } | null;
  } | null;
  source: {
    id: string;
    name: string;
    host: string;
    phpVersion: string | null;
    status: string;
  } | null;
  target: {
    id: string;
    name: string;
    host: string;
    phpVersion: string | null;
    status: string;
  } | null;
  targetName: string | null;
  profile: { id: string; name: string; version: number; spec: Record<string, unknown> } | null;
  plan: {
    id: string;
    version: number;
    status: string;
    steps: PlanStep[];
    reasons: { targetPhp?: string | null; phpReasons?: string[]; facts?: string[] };
    createdAt: string;
    approvalsNeeded: { planWide: boolean; individual: number };
  } | null;
  approvals: Approval[];
  blockingFindings: Finding[];
  findings: Finding[];
  runs: RunSummary[];
  stageRuns: Record<
    string,
    {
      runId: string;
      state: string;
      createdAt: string;
      steps: { key: string; status: string; error: string | null }[];
    }
  >;
  backups: {
    id: string;
    kind: 'database' | 'files';
    serverName: string | null;
    location: string;
    sizeBytes: number | null;
    sha256: string | null;
    verifiedAt: string | null;
    runId: string | null;
    createdAt: string;
  }[];
  rehearsals: {
    id: string;
    planVersion: number;
    status: string;
    checks: { name: string; passed: boolean; detail?: string }[];
    githubRunUrl: string | null;
    createdAt: string;
  }[];
}

export function useMigrations() {
  return useQuery({
    queryKey: ['migrations'],
    queryFn: () => api<{ items: MigrationSummary[] }>('/migrations'),
  });
}

export function useMigration(id: string | undefined) {
  return useQuery({
    queryKey: ['migration', id],
    queryFn: () => api<MigrationDetail>(`/migrations/${id}`),
    enabled: Boolean(id),
    staleTime: 0,
    refetchOnMount: 'always',
    // Follow live stages (test deploys report their GitHub run as it progresses).
    refetchInterval: (q) =>
      Object.values(q.state.data?.stageRuns ?? {}).some((r) =>
        ['queued', 'running', 'waiting_approval'].includes(r.state),
      )
        ? 4000
        : false,
  });
}

export function useApprovals(status: 'pending' | 'decided' | 'all' = 'pending') {
  return useQuery({
    queryKey: ['approvals', status],
    queryFn: () => api<{ items: InboxApproval[] }>(`/approvals?status=${status}`),
    refetchInterval: 30_000,
  });
}
