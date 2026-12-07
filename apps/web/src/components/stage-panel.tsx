import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { type PlanStep, type Stage, stageLabels } from '@tulia/shared';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatusBadge,
} from '@tulia/ui';
import { Play } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api';
import type { MigrationDetail } from '../lib/migrations';
import { usePermission } from '../lib/shell-data';
import { ServerComparison } from './comparison';
import { PreflightList, rolledBack, StartCutover } from './cutover';
import { TierBadge } from './plan';
import { StepStatusBadge } from './run-status';

const runnable = ['prepare', 'restore', 'rehearse', 'cutover', 'monitor'] as const;

const purpose: Record<(typeof runnable)[number], string> = {
  prepare:
    'Builds the new server from the profile: base system, PHP, database, deploy user, sudo allowlist, Nginx, scheduler (off) and log rotation. The old server is not touched.',
  restore:
    'Backs up the old server, verifies the backup, copies it, then restores the database, release, .env and storage on the new server and checks its health.',
  rehearse:
    'Two real CI deploys to the new server, then a read-only comparison of the old and new servers. All must pass before go-live unlocks.',
  cutover:
    'Moves live traffic: maintenance, final sync, scheduler switch and the static IP. A tested rollback stays one click away.',
  monitor: 'Watches the new server for the agreed window before the old one is stopped.',
};

/** What the start button says for each stage. */
const startLabel: Record<(typeof runnable)[number], string> = {
  prepare: 'Set up the new server',
  restore: 'Start Restore',
  rehearse: 'Run test deploys',
  cutover: 'Go live',
  monitor: 'Start Monitor',
};

/** The stage that needs attention next: the first runnable stage that has not succeeded. */
export function focusStage(m: MigrationDetail): (typeof runnable)[number] | null {
  if (!m.plan || m.signedOffAt) return null;
  // After a rollback the next action is going live again.
  if (rolledBack(m)) return 'cutover';
  for (const s of runnable) {
    if (!m.plan.steps.some((x) => x.stage === s)) continue;
    if (m.stageRuns[s]?.state !== 'succeeded') return s;
  }
  return null;
}

interface Bundle {
  bundleId: string;
  ramGb: number;
  cpuCount: number;
  diskGb: number;
  priceUsdMonthly: number;
}

export function StagePanel({ migration: m }: { migration: MigrationDetail }) {
  const stage = focusStage(m);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canRun = usePermission('operations.run');
  const bundle = (m.profile?.spec.instance as { bundle?: string } | undefined)?.bundle;
  const bundles = useQuery({
    queryKey: ['bundles'],
    queryFn: () => api<{ items: Bundle[] }>('/integrations/lightsail/bundles'),
    retry: false,
    enabled: stage === 'prepare',
  });
  const canRequest = usePermission('migrations.write');
  const request = useMutation({
    mutationFn: () =>
      api<{ created: number }>(`/plans/${m.plan!.id}/request-approvals`, { method: 'POST' }),
    onSuccess: (r) => {
      toast.success(
        r.created
          ? `Requested ${r.created} approval${r.created === 1 ? '' : 's'}`
          : 'Approvals already requested',
      );
      qc.invalidateQueries({ queryKey: ['migration', m.id] });
      qc.invalidateQueries({ queryKey: ['approvals'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const regenerate = useMutation({
    mutationFn: () => api(`/migrations/${m.id}/plans`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('New plan version generated. Request its approval to continue.');
      qc.invalidateQueries({ queryKey: ['migration', m.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const start = useMutation({
    mutationFn: (s: string) =>
      api<{ runId: string }>(`/migrations/${m.id}/stages/${s}/run`, { method: 'POST' }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['migration', m.id] });
      navigate({ to: '/runs/$runId', params: { runId: r.runId } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!m.plan || !stage) return null;
  const steps = m.plan.steps.filter((s) => s.stage === stage);
  const latest = m.stageRuns[stage];
  // After a rollback the earlier go-live run is history: show the checklist fresh.
  const run = stage === 'cutover' && rolledBack(m) ? undefined : latest;
  const statusOf = (s: PlanStep) => run?.steps.find((x) => x.key === s.key)?.status ?? 'pending';
  const planApproved = m.approvals.some(
    (a) => !a.invalidated && a.stepKey === null && a.decision === 'approved',
  );
  const planApproval = m.approvals.find((a) => !a.invalidated && a.stepKey === null);
  const planReplaced = m.plan.status === 'superseded';
  const planWaiting = planApproval?.decision === 'pending' && !planApproval.expired;
  const price = bundles.data?.items.find((b) => b.bundleId === bundle);
  const busy = run && ['queued', 'running', 'waiting_approval'].includes(run.state);
  const done = steps.filter((s) => statusOf(s) === 'succeeded').length;

  return (
    <Card className="border-accent/50">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <CardTitle>Next: {stageLabels[stage as Stage]}</CardTitle>
          <CardDescription>{purpose[stage]}</CardDescription>
        </div>
        {canRun && stage === 'cutover' && !busy ? (
          <StartCutover
            migration={m}
            disabled={!planApproved || m.preflight.some((i) => !i.ok && !i.optional)}
          />
        ) : canRun ? (
          busy ? (
            <Button asChild>
              <Link to="/runs/$runId" params={{ runId: run.runId }}>
                Open the run
              </Link>
            </Button>
          ) : (
            <Button onClick={() => start.mutate(stage)} disabled={start.isPending || !planApproved}>
              <Play aria-hidden="true" />
              {run?.state === 'failed' ? `${startLabel[stage]} again` : startLabel[stage]}
            </Button>
          )
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!planApproved ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-attention/40 p-3">
            <p className="text-sm text-attention">
              {planReplaced
                ? `Plan version ${m.plan.version} is out of date. Regenerate the plan, then request approval for the new version.`
                : planWaiting
                  ? `Plan version ${m.plan.version} is waiting for its approval. This stage can start once it is approved.`
                  : planApproval?.decision === 'rejected'
                    ? `Plan version ${m.plan.version} was rejected. Regenerate the plan, then request approval again.`
                    : `Plan version ${m.plan.version} needs its approval before this stage can start.`}
            </p>
            {planReplaced ? (
              canRequest ? (
                <Button
                  variant="secondary"
                  onClick={() => regenerate.mutate()}
                  disabled={regenerate.isPending}
                >
                  Regenerate plan
                </Button>
              ) : null
            ) : planWaiting ? (
              <Button variant="secondary" asChild>
                <Link to="/approvals" search={{ migration: m.id }}>
                  Review the approval
                </Link>
              </Button>
            ) : planApproval?.decision !== 'rejected' && canRequest ? (
              <Button
                variant="secondary"
                onClick={() => request.mutate()}
                disabled={request.isPending}
              >
                Request approvals
              </Button>
            ) : null}
          </div>
        ) : null}
        {stage === 'cutover' && !busy ? <PreflightList items={m.preflight} /> : null}
        {stage === 'rehearse' || (stage === 'cutover' && !busy) ? <ServerComparison m={m} /> : null}
        {stage === 'prepare' && bundle ? (
          <p className="rounded-md bg-muted p-3 text-sm">
            Bundle {bundle}
            {price ? (
              <>
                {' '}
                ({price.ramGb} GB RAM, {price.cpuCount} vCPU, {price.diskGb} GB SSD): estimated{' '}
                <strong>${price.priceUsdMonthly} per month</strong>. The static IP is free while
                attached.
              </>
            ) : (
              '. Connect AWS to see the monthly price.'
            )}
          </p>
        ) : null}
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            {done} of {steps.length} steps done
          </span>
          {run ? (
            <StatusBadge
              status={
                run.state === 'succeeded'
                  ? 'healthy'
                  : run.state === 'failed'
                    ? 'blocked'
                    : run.state === 'waiting_approval'
                      ? 'attention'
                      : 'running'
              }
              label={run.state.replace('_', ' ')}
            />
          ) : null}
        </div>
        <ol
          className="flex flex-col divide-y divide-border rounded-md border border-border"
          aria-label={`${stageLabels[stage as Stage]} checklist`}
        >
          {steps.map((s) => (
            <li key={s.key} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <StepStatusBadge status={statusOf(s) as never} />
              <span className="flex-1">{s.title}</span>
              <TierBadge tier={s.tier} />
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
