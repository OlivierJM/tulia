import { type Status, StatusBadge } from '@keelson/ui';
import type { RunState, RunStep } from '../lib/runs';

const runMap: Record<RunState, { status: Status; label: string }> = {
  queued: { status: 'unknown', label: 'Queued' },
  running: { status: 'running', label: 'Running' },
  waiting_approval: { status: 'attention', label: 'Waiting for approval' },
  paused: { status: 'attention', label: 'Paused' },
  succeeded: { status: 'healthy', label: 'Succeeded' },
  failed: { status: 'blocked', label: 'Failed' },
  cancelled: { status: 'unknown', label: 'Cancelled' },
  rolled_back: { status: 'attention', label: 'Rolled back' },
};

export function RunStateBadge({ state }: { state: RunState }) {
  const m = runMap[state];
  return <StatusBadge status={m.status} label={m.label} />;
}

const stepMap: Record<RunStep['status'], { status: Status; label: string }> = {
  pending: { status: 'unknown', label: 'Pending' },
  running: { status: 'running', label: 'Running' },
  waiting_approval: { status: 'attention', label: 'Needs approval' },
  succeeded: { status: 'healthy', label: 'Done' },
  failed: { status: 'blocked', label: 'Failed' },
  skipped: { status: 'unknown', label: 'Skipped' },
  cancelled: { status: 'unknown', label: 'Cancelled' },
};

export function StepStatusBadge({ status }: { status: RunStep['status'] }) {
  const m = stepMap[status];
  return <StatusBadge status={m.status} label={m.label} />;
}

export function duration(from: string | null, to: string | null): string {
  if (!from) return '';
  const ms = (to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime();
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
