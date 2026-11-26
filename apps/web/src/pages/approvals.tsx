import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { sectionLabels } from '@tulia/shared';
import {
  Button,
  Card,
  CardContent,
  cn,
  EmptyState,
  Field,
  Input,
  PageHeader,
  RelativeTime,
  Skeleton,
  Textarea,
} from '@tulia/ui';
import { ArrowRight, ChevronLeft, ClipboardCheck, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { FormError } from '../components/common';
import { TierBadge } from '../components/plan';
import { api, errorMessage } from '../lib/api';
import { type InboxApproval, useApprovals, useMigration } from '../lib/migrations';
import { usePermission } from '../lib/shell-data';

export default function ApprovalsPage() {
  const { migration: fromMigration } = useSearch({ from: '/app/approvals' });
  const approvals = useApprovals('pending');
  const [selected, setSelected] = useState<string | null>(null);
  const all = approvals.data?.items ?? [];
  // Coming from a migration: its approvals first, so the next one is picked after each decision.
  const items = fromMigration
    ? [
        ...all.filter((a) => a.migrationId === fromMigration),
        ...all.filter((a) => a.migrationId !== fromMigration),
      ]
    : all;
  const current = items.find((a) => a.id === selected) ?? items[0];
  const leftForMigration = fromMigration
    ? all.filter((a) => a.migrationId === fromMigration).length
    : 0;
  return (
    <>
      {fromMigration ? <BackToMigration id={fromMigration} /> : null}
      <PageHeader
        title="Approvals"
        description="Decisions waiting for you. Each one shows what will change, where, whether it can be undone and who decides."
      />
      {approvals.isLoading ? (
        <Skeleton className="h-64" />
      ) : fromMigration && leftForMigration === 0 ? (
        <MigrationDone id={fromMigration} othersPending={items.length} />
      ) : null}
      {approvals.isLoading ? null : items.length === 0 ? (
        fromMigration ? null : (
          <EmptyState
            icon={ClipboardCheck}
            title="Nothing to approve"
            description="When someone requests approval for a migration plan or a step that replaces data, it appears here and approvers are notified."
          />
        )
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
          <ul className="flex flex-col gap-2" aria-label="Pending approvals">
            {items.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => setSelected(a.id)}
                  aria-current={current?.id === a.id ? 'true' : undefined}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-md border border-border bg-surface-raised p-3 text-left text-sm hover:border-border-strong',
                    current?.id === a.id && 'border-accent',
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      {a.step?.title ?? `Plan version ${a.planVersion}`}
                    </span>
                    <TierBadge tier={a.tier} />
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {a.migrationName ?? 'Server action'}
                    {a.serverName ? ` · ${a.serverName}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {current ? <ReviewPanel key={current.id} approval={current} /> : null}
        </div>
      )}
    </>
  );
}

function BackToMigration({ id }: { id: string }) {
  const m = useMigration(id);
  return (
    <Link
      to="/migrations/$migrationId"
      params={{ migrationId: id }}
      className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ChevronLeft className="size-4" aria-hidden="true" />
      {m.data?.name ?? 'Back to the migration'}
    </Link>
  );
}

/** Shown once the migration the user came from has nothing left to approve. */
function MigrationDone({ id, othersPending }: { id: string; othersPending: number }) {
  const m = useMigration(id);
  const name = m.data?.name ?? 'this migration';
  return (
    <EmptyState
      icon={ClipboardCheck}
      title={`Nothing left to approve for ${name}`}
      description={
        othersPending
          ? `Continue the migration, or decide the ${othersPending} approval${othersPending === 1 ? '' : 's'} below for other migrations.`
          : 'Continue the migration from where you left it.'
      }
      action={
        <Button asChild>
          <Link to="/migrations/$migrationId" params={{ migrationId: id }}>
            Continue migration
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      }
      className={othersPending ? 'mb-6' : undefined}
    />
  );
}

function ReviewPanel({ approval: a }: { approval: InboxApproval }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canDecide = usePermission('approvals.decide');
  const [comment, setComment] = useState('');
  const [confirmName, setConfirmName] = useState('');
  const typed = a.tier === 'destructive' || a.tier === 'cutover';
  const diff = useQuery({
    queryKey: ['plan-diff', a.planId],
    queryFn: () =>
      api<{
        againstVersion: number | null;
        added: { key: string; title: string }[];
        removed: { key: string; title: string }[];
        changed: { after: { key: string; title: string } }[];
      }>(`/plans/${a.planId}/diff`),
  });
  const decide = useMutation({
    mutationFn: (decision: 'approved' | 'rejected') =>
      api(`/approvals/${a.id}/decide`, {
        body: { decision, comment: comment || undefined, confirmName: confirmName || undefined },
      }),
    onSuccess: (_r, decision) => {
      const migrationId = a.migrationId;
      const serverId = a.planServerId;
      toast.success(decision === 'approved' ? 'Approved' : 'Rejected', {
        action: migrationId
          ? {
              label: 'Open migration',
              onClick: () => navigate({ to: '/migrations/$migrationId', params: { migrationId } }),
            }
          : serverId
            ? {
                label: 'Open server',
                onClick: () => navigate({ to: '/servers/$serverId', params: { serverId } }),
              }
            : undefined,
      });
      qc.invalidateQueries({ queryKey: ['approvals'] });
      if (migrationId) qc.invalidateQueries({ queryKey: ['migration', migrationId] });
      if (serverId) qc.invalidateQueries({ queryKey: ['php', serverId] });
    },
  });
  const blocked = a.blockingFindings.length > 0;
  return (
    <Card>
      <CardContent className="flex flex-col gap-5 p-5">
        <div className="flex flex-col gap-1">
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
            {a.step?.title ?? `Approve plan version ${a.planVersion}`}
            <TierBadge tier={a.tier} />
          </h2>
          <p className="text-sm text-muted-foreground">
            {a.migrationId ? (
              <Link
                to="/migrations/$migrationId"
                params={{ migrationId: a.migrationId }}
                className="underline"
              >
                {a.migrationName}
              </Link>
            ) : a.planServerId ? (
              <>
                Server action on{' '}
                <Link
                  to="/servers/$serverId"
                  params={{ serverId: a.planServerId }}
                  className="underline"
                >
                  {a.serverName}
                </Link>
              </>
            ) : null}{' '}
            · expires <RelativeTime value={a.expiresAt} />
          </p>
        </div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">What will change</dt>
            <dd>
              {a.step
                ? a.step.why
                : `${a.planSummary?.additiveSteps.length ?? 0} reversible steps on the new server, out of ${a.planSummary?.totalSteps ?? 0}. Read-only steps need no approval; steps that replace data are approved one by one, go-live and rollback once each.`}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">On which server</dt>
            <dd>
              {a.serverName ?? (a.step?.server === 'none' ? 'AWS or GitHub' : 'The new server')}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Can it be undone?</dt>
            <dd>{a.undo}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Backup</dt>
            <dd>
              {!a.migrationId
                ? 'No app data or database is touched: only installed PHP packages and their settings change. The server is scanned again afterwards.'
                : a.tier === 'destructive'
                  ? 'A verified backup is taken earlier in the same plan; the step does not run without it.'
                  : a.stepKey === 'rollback'
                    ? 'Rollback copies no data. It reports any writes made on the new server since go-live, so they can be reconciled.'
                    : a.groupSteps
                      ? 'A final backup is taken and verified during the go-live, and the old server stays intact until the migration is finished.'
                      : 'The old server is not changed by reversible steps.'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Who must approve</dt>
            <dd>An approver, admin or owner other than the requester.</dd>
          </div>
        </dl>
        {a.groupSteps ? (
          <details className="text-sm" open>
            <summary className="cursor-pointer text-accent">
              The {a.groupSteps.length} steps this approval covers
            </summary>
            <ol className="mt-2 flex list-decimal flex-col gap-1 pl-5">
              {a.groupSteps.map((s) => (
                <li key={s.key}>{s.title}</li>
              ))}
            </ol>
          </details>
        ) : null}
        {a.planSummary ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-accent">Show the reversible steps</summary>
            <ul className="mt-2 flex flex-col gap-1">
              {a.planSummary.additiveSteps.map((s) => (
                <li key={s.key}>
                  <span className="text-muted-foreground">{sectionLabels[s.stage]}:</span> {s.title}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <div className={cn('text-sm', !a.migrationId && 'hidden')}>
          <h3 className="mb-1 text-xs text-muted-foreground">
            Changes since the last approved version
          </h3>
          {diff.data?.againstVersion === null || diff.data === undefined ? (
            <p>This is the first version of the plan.</p>
          ) : diff.data.added.length + diff.data.removed.length + diff.data.changed.length === 0 ? (
            <p>No step changes since version {diff.data.againstVersion}.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {diff.data.added.map((s) => (
                <li key={`a-${s.key}`}>Added: {s.title}</li>
              ))}
              {diff.data.removed.map((s) => (
                <li key={`r-${s.key}`}>Removed: {s.title}</li>
              ))}
              {diff.data.changed.map((s) => (
                <li key={`c-${s.after.key}`}>Changed: {s.after.title}</li>
              ))}
            </ul>
          )}
        </div>
        {blocked ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-md bg-blocked-soft p-3 text-sm text-blocked"
          >
            <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            Blocked by: {a.blockingFindings.map((f) => f.title).join('; ')}. Resolve these before
            approving.
          </p>
        ) : null}
        {canDecide ? (
          <div className="flex flex-col gap-3">
            {typed ? (
              <Field
                label={`Type the server name to approve (${a.serverName ?? a.migrationName ?? ''})`}
              >
                {(p) => (
                  <Input
                    {...p}
                    autoComplete="off"
                    value={confirmName}
                    onChange={(e) => setConfirmName(e.target.value)}
                  />
                )}
              </Field>
            ) : null}
            <Field label="Comment" hint="Required when rejecting.">
              {(p) => (
                <Textarea
                  {...p}
                  className="min-h-16 font-sans text-sm"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              )}
            </Field>
            <FormError message={decide.error ? errorMessage(decide.error) : null} />
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => decide.mutate('approved')}
                disabled={
                  decide.isPending ||
                  blocked ||
                  (typed && confirmName.trim() !== (a.serverName ?? a.migrationName ?? ''))
                }
              >
                Approve
              </Button>
              <Button
                variant="secondary"
                onClick={() => decide.mutate('rejected')}
                disabled={decide.isPending || !comment.trim()}
              >
                Reject
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Your role can view approvals but not decide them.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
