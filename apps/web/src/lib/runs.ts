import type { Tier } from '@keelson/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from './api';

export type RunState =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'paused'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'rolled_back';

export interface RunSummary {
  id: string;
  kind: string;
  title: string;
  workflow: string | null;
  operationId: string | null;
  serverId: string | null;
  serverName: string | null;
  migrationId: string | null;
  planVersion: number | null;
  state: RunState;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface RunStep {
  id: string;
  position: number;
  stepKey: string;
  title: string;
  description: string | null;
  operationId: string;
  tier: Tier;
  serverId: string | null;
  status:
    | 'pending'
    | 'running'
    | 'waiting_approval'
    | 'succeeded'
    | 'failed'
    | 'skipped'
    | 'cancelled';
  attempt: number;
  scriptHash: string | null;
  inputHash: string | null;
  output: string;
  changes: string[];
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface RunDetail extends RunSummary {
  steps: RunStep[];
  servers: Record<string, string>;
  lastEventId: number;
}

export const TERMINAL: RunState[] = ['succeeded', 'failed', 'cancelled', 'rolled_back'];

export function useRuns(filters: Record<string, string | undefined> = {}) {
  const qs = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v) as [string, string][],
  ).toString();
  return useQuery({
    queryKey: ['runs', filters],
    queryFn: () => api<{ items: RunSummary[] }>(`/runs${qs ? `?${qs}` : ''}`),
    refetchInterval: (q) =>
      q.state.data?.items.some((r) => !TERMINAL.includes(r.state)) ? 3000 : false,
  });
}

/**
 * Loads a run, then follows its event stream (SSE). Log lines are appended live; step and state
 * events refetch the run. EventSource reconnects on its own and sends Last-Event-ID.
 */
export function useLiveRun(runId: string) {
  const qc = useQueryClient();
  const run = useQuery({
    queryKey: ['run', runId],
    queryFn: () => api<RunDetail>(`/runs/${runId}`),
  });
  const [live, setLive] = useState<Record<string, string>>({});
  const [connected, setConnected] = useState(false);
  // Subscribe once per run, after the first load; later refetches must not close the stream.
  const ready = run.data !== undefined;
  const startAfter = useRef<number | null>(null);
  const finishedAtLoad = useRef(false);
  if (ready && startAfter.current === null) {
    startAfter.current = run.data.lastEventId;
    finishedAtLoad.current = TERMINAL.includes(run.data.state);
  }

  useEffect(() => {
    if (!ready || finishedAtLoad.current) return;
    const es = new EventSource(`/api/v1/runs/${runId}/events?after=${startAfter.current ?? 0}`);
    const refetch = () => qc.invalidateQueries({ queryKey: ['run', runId] });
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('log', (e) => {
      const p = JSON.parse((e as MessageEvent).data) as { stepId: string; text: string };
      setLive((prev) => ({ ...prev, [p.stepId]: (prev[p.stepId] ?? '') + p.text }));
    });
    for (const type of ['step.started', 'step.finished', 'step.waiting_approval', 'run.state'])
      es.addEventListener(type, refetch);
    es.addEventListener('end', () => {
      refetch();
      qc.invalidateQueries({ queryKey: ['runs'] });
      es.close();
      setConnected(false);
    });
    return () => es.close();
  }, [ready, runId, qc]);

  return { run, live, connected };
}
