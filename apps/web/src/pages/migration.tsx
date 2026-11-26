import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { approvalGroups, isApprovalGroup, operationMeta, stageLabels } from '@tulia/shared';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ErrorNotice,
  PageHeader,
  RelativeTime,
  SeverityBadge,
  Skeleton,
  StatusBadge,
} from '@tulia/ui';
import { ChevronLeft, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { BackupsCard } from '../components/backups-card';
import { RollbackBar, SignOffCard } from '../components/cutover';
import { KitPanel } from '../components/kit-panel';
import { PlanReview, StageTracker, TierBadge } from '../components/plan';
import { RehearsalPanel } from '../components/rehearsal-panel';
import { RunStateBadge } from '../components/run-status';
import { focusStage, StagePanel } from '../components/stage-panel';
import { api, errorMessage } from '../lib/api';
import { type Approval, useMigration } from '../lib/migrations';
import { usePermission } from '../lib/shell-data';

function approvalStatus(a: Approval) {
  if (a.invalidated) return <StatusBadge status="unknown" label="Replaced" />;
  if (a.decision === 'approved')
    return <StatusBadge status="healthy" label={a.consumed ? 'Used' : 'Approved'} />;
  if (a.decision === 'rejected') return <StatusBadge status="blocked" label="Rejected" />;
  if (a.expired) return <StatusBadge status="unknown" label="Expired" />;
  return <StatusBadge status="attention" label="Waiting" />;
}

export default function MigrationPage() {
  const { migrationId } = useParams({ from: '/app/migrations/$migrationId' });
  const m = useMigration(migrationId);
  const qc = useQueryClient();
  const canWrite = usePermission('migrations.write');
  const refresh = () => qc.invalidateQueries({ queryKey: ['migration', migrationId] });
  const regenerate = useMutation({
    mutationFn: () => api(`/migrations/${migrationId}/plans`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('New plan version generated. Earlier approvals no longer apply.');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const request = useMutation({
    mutationFn: (planId: string) =>
      api<{ created: number }>(`/plans/${planId}/request-approvals`, { method: 'POST' }),
    onSuccess: (r) => {
      toast.success(
        r.created
          ? `Requested ${r.created} approval${r.created === 1 ? '' : 's'}`
          : 'Approvals already requested',
      );
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (m.isLoading) return <Skeleton className="h-96" />;
  if (!m.data)
    return (
      <ErrorNotice
        title="This migration could not be loaded"
        happened={errorMessage(m.error)}
        next={
          <Link to="/migrations" className="underline">
            See all migrations
          </Link>
        }
      />
    );
  const d = m.data;
  const plan = d.plan;
  const live = d.approvals.filter((a) => !a.invalidated);
  const pending = live.filter((a) => a.decision === 'pending' && !a.expired);
  const planApproved =
    Boolean(plan) && live.length > 0 && live.every((a) => a.decision === 'approved');

  let nextAction: { label: string; onClick?: () => void; to?: string; disabled?: boolean } | null =
    null;
  if (!plan || plan.status === 'superseded')
    nextAction = {
      label: plan ? 'Regenerate plan' : 'Generate plan',
      onClick: () => regenerate.mutate(),
    };
  else if (live.length === 0)
    nextAction = { label: 'Request approvals', onClick: () => request.mutate(plan.id) };
  else if (pending.length)
    nextAction = {
      label: `Review ${pending.length} pending approval${pending.length === 1 ? '' : 's'}`,
      to: '/approvals',
    };

  return (
    <>
      <Link
        to="/migrations"
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Migrations
      </Link>
      <PageHeader
        title={d.name}
        description={
          <>
            {d.source?.name ?? '?'} → {d.targetName ?? 'new server'}
            {d.profile ? ` · profile ${d.profile.name} v${d.profile.version}` : ''}
          </>
        }
        actions={
          canWrite ? (
            <>
              {plan && plan.status !== 'superseded' ? (
                <Button
                  variant="secondary"
                  onClick={() => regenerate.mutate()}
                  disabled={regenerate.isPending}
                >
                  <RefreshCw aria-hidden="true" />
                  Regenerate plan
                </Button>
              ) : null}
              {nextAction ? (
                nextAction.to ? (
                  <Button asChild>
                    <Link to="/approvals" search={{ migration: d.id }}>
                      {nextAction.label}
                    </Link>
                  </Button>
                ) : (
                  <Button
                    onClick={nextAction.onClick}
                    disabled={regenerate.isPending || request.isPending}
                  >
                    {nextAction.label}
                  </Button>
                )
              ) : null}
            </>
          ) : null
        }
      >
        <Card>
          <CardContent className="p-4">
            <StageTracker current={d.stage} />
          </CardContent>
        </Card>
      </PageHeader>

      <RollbackBar migration={d} />

      {d.blockingFindings.length ? (
        <div className="mb-6">
          <ErrorNotice
            title="Blocked"
            happened={`${d.blockingFindings.length} blocking issue${d.blockingFindings.length === 1 ? '' : 's'}: ${d.blockingFindings.map((f) => f.title).join('; ')}.`}
            unchanged="Nothing has run. The plan cannot be approved until these are resolved."
            next="Fix the cause (for example the profile's PHP version or extensions), run a scan again, then regenerate the plan."
          />
        </div>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-6">
          <StagePanel migration={d} />
          {plan && !focusStage(d) && d.stageRuns.cutover?.state === 'succeeded' ? (
            <SignOffCard migration={d} />
          ) : null}
          {focusStage(d) === 'rehearse' || d.rehearsals.length ? (
            <RehearsalPanel migration={d} />
          ) : null}
          {d.plan && ['restore', 'rehearse'].includes(focusStage(d) ?? '') ? (
            <KitPanel migrationId={d.id} />
          ) : null}
          <Card>
            <CardHeader>
              <CardTitle>{d.stage === 'done' ? 'Done' : `${stageLabels[d.stage]} stage`}</CardTitle>
              <CardDescription>
                {plan ? (
                  <>
                    Plan version {plan.version} ({plan.status.replace('_', ' ')}), generated{' '}
                    <RelativeTime value={plan.createdAt} />. {plan.steps.length} steps.
                  </>
                ) : (
                  "No plan yet. Generate one from the old server's scan and the new server's profile."
                )}
              </CardDescription>
            </CardHeader>
            {plan ? (
              <CardContent className="flex flex-col gap-4">
                {plan.reasons.targetPhp ? (
                  <div className="rounded-md bg-accent-soft p-3 text-sm text-accent-soft-foreground">
                    <p className="font-medium">New server PHP {plan.reasons.targetPhp}</p>
                    <ul className="mt-1 list-disc pl-5">
                      {(plan.reasons.phpReasons ?? []).map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <PlanReview
                  steps={plan.steps}
                  names={{ source: d.source?.name ?? 'source', target: d.targetName ?? 'target' }}
                />
              </CardContent>
            ) : null}
          </Card>
        </div>
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Approvals</CardTitle>
              <CardDescription>
                {planApproved
                  ? 'Every approval for this plan version is in.'
                  : plan
                    ? `${pending.length} waiting. Approvals expire and are replaced when the plan changes.`
                    : 'Requested once a plan exists.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {live.length === 0 ? (
                <p className="text-sm text-muted-foreground">None requested for this version.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {live.map((a) => (
                    <li
                      key={a.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-sm"
                    >
                      <span className="flex items-center gap-2">
                        <TierBadge tier={a.tier} />
                        {isApprovalGroup(a.stepKey)
                          ? approvalGroups[a.stepKey].title
                          : a.stepKey
                            ? (plan?.steps.find((s) => s.key === a.stepKey)?.title ??
                              operationMeta[a.operationId ?? '']?.title)
                            : 'Plan approval'}
                      </span>
                      {approvalStatus(a)}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Issues</CardTitle>
              <CardDescription>
                Open on the old server, the new server and this migration.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {d.findings.length === 0 ? (
                <p className="text-sm text-muted-foreground">None open.</p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm">
                  {d.findings.slice(0, 12).map((f) => (
                    <li key={f.id} className="flex items-start gap-2">
                      <SeverityBadge severity={f.severity} />
                      <span>
                        {f.title}
                        <span className="block text-xs text-muted-foreground">{f.serverName}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <BackupsCard backups={d.backups} />
          {d.runs.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Runs</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col gap-2 text-sm">
                  {d.runs.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-2">
                      <Link to="/runs/$runId" params={{ runId: r.id }} className="hover:underline">
                        {r.title}
                      </Link>
                      <RunStateBadge state={r.state} />
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
