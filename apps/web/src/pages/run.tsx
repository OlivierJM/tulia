import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { tierLabels } from '@tulia/shared';
import {
  Badge,
  Button,
  Card,
  CardContent,
  cn,
  ErrorNotice,
  Input,
  PageHeader,
  RelativeTime,
  Skeleton,
  Tooltip,
} from '@tulia/ui';
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  ClipboardCheck,
  Copy,
  RotateCcw,
  Search,
  Square,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { duration, RunStateBadge, StepStatusBadge } from '../components/run-status';
import { api, errorMessage } from '../lib/api';
import { useMigration } from '../lib/migrations';
import { type RunDetail, type RunStep, TERMINAL, useLiveRun } from '../lib/runs';
import { usePermission } from '../lib/shell-data';

const tierVariant = {
  read: 'read',
  additive: 'additive',
  destructive: 'destructive',
  cutover: 'cutover',
} as const;

export default function RunPage() {
  const { runId } = useParams({ from: '/app/runs/$runId' });
  const { run, live, connected } = useLiveRun(runId);
  const qc = useQueryClient();
  const canRun = usePermission('operations.run');
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  const cancel = useMutation({
    mutationFn: () => api(`/runs/${runId}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Cancel requested');
      qc.invalidateQueries({ queryKey: ['run', runId] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const retry = useMutation({
    mutationFn: () => api(`/runs/${runId}/retry`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Retrying from the failed step');
      window.location.reload();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const r = run.data;
  const active = r?.steps.find(
    (s) => s.status === 'running' || s.status === 'failed' || s.status === 'waiting_approval',
  );
  const shown = open ?? active?.id ?? r?.steps.at(-1)?.id ?? null;
  const changes = useMemo(
    () => r?.steps.flatMap((s) => s.changes.map((c) => ({ step: s.title, change: c }))) ?? [],
    [r],
  );

  if (run.isLoading) return <Skeleton className="h-96" />;
  if (!r)
    return (
      <ErrorNotice
        title="This run could not be loaded"
        happened={errorMessage(run.error)}
        next={
          <Link to="/runs" className="underline">
            See all runs
          </Link>
        }
      />
    );
  const finished = TERMINAL.includes(r.state);

  return (
    <>
      <RunBackLink run={r} />
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {r.title}
            <RunStateBadge state={r.state} />
          </span>
        }
        description={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              Started <RelativeTime value={r.startedAt ?? r.createdAt} />
            </span>
            {r.startedAt ? <span>{duration(r.startedAt, r.finishedAt)}</span> : null}
            {!finished ? (
              <span className="inline-flex items-center gap-1">
                {connected ? (
                  <Wifi className="size-3.5" aria-hidden="true" />
                ) : (
                  <WifiOff className="size-3.5" aria-hidden="true" />
                )}
                {connected ? 'Live' : 'Reconnecting…'}
              </span>
            ) : null}
          </span>
        }
        actions={
          canRun ? (
            <>
              {!finished ? (
                <Button
                  variant="secondary"
                  onClick={() => cancel.mutate()}
                  disabled={cancel.isPending}
                >
                  <Square aria-hidden="true" />
                  Cancel run
                </Button>
              ) : null}
              {r.state === 'failed' ? (
                <Button onClick={() => retry.mutate()} disabled={retry.isPending}>
                  <RotateCcw aria-hidden="true" />
                  Retry from the failed step
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      <RunNextStep run={r} />
      {r.state === 'failed' && r.error ? (
        <div className="mb-6">
          <ErrorNotice
            title="The run stopped"
            happened={r.error}
            unchanged="Steps after the failed one did not run."
            next="Read the log of the failed step, fix the cause, then retry from that step."
          />
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <ol className="flex flex-col gap-2" aria-label="Steps">
          {r.steps.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => setOpen(s.id)}
                aria-current={shown === s.id ? 'step' : undefined}
                className={cn(
                  'flex w-full flex-col gap-1.5 rounded-md border border-border bg-surface-raised p-3 text-left hover:border-border-strong',
                  shown === s.id && 'border-accent',
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    {s.position + 1}. {s.title}
                  </span>
                  <StepStatusBadge status={s.status} />
                </span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant={tierVariant[s.tier]}>{tierLabels[s.tier]}</Badge>
                  {s.serverId && r.servers[s.serverId] ? (
                    <span>{r.servers[s.serverId]}</span>
                  ) : null}
                  {s.startedAt ? <span>{duration(s.startedAt, s.finishedAt)}</span> : null}
                  {s.attempt > 1 ? <span>attempt {s.attempt}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ol>
        <div className="flex min-w-0 flex-col gap-4">
          {r.steps
            .filter((s) => s.id === shown)
            .map((s) => (
              <StepPanel
                key={s.id}
                step={s}
                liveText={live[s.id]}
                filter={filter}
                onFilter={setFilter}
              />
            ))}
          {finished ? (
            <Card>
              <CardContent className="flex flex-col gap-2 p-5">
                <h2 className="text-sm font-semibold">What was changed</h2>
                {changes.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nothing on any server was changed by this run.
                  </p>
                ) : (
                  <ul className="list-disc pl-5 text-sm">
                    {changes.map((c) => (
                      <li key={`${c.step}-${c.change}`}>
                        {c.change} <span className="text-muted-foreground">({c.step})</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}

function StepPanel({
  step,
  liveText,
  filter,
  onFilter,
}: {
  step: RunStep;
  liveText: string | undefined;
  filter: string;
  onFilter: (v: string) => void;
}) {
  const [details, setDetails] = useState(false);
  const text = step.status === 'running' && liveText ? liveText : step.output || liveText || '';
  const lines = text.split('\n');
  const visible = filter
    ? lines.filter((l) => l.toLowerCase().includes(filter.toLowerCase()))
    : lines;
  return (
    <Card>
      <CardContent className="flex flex-col gap-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">{step.title}</h2>
            {step.description ? (
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{step.description}</p>
            ) : null}
          </div>
          <span className="font-mono text-xs text-muted-foreground">{step.operationId}</span>
        </div>
        {step.error ? (
          <p className="rounded-md bg-blocked-soft px-3 py-2 text-sm text-blocked">{step.error}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56">
            <Search
              className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="Search the log"
              placeholder="Search log"
              className="pl-8"
              value={filter}
              onChange={(e) => onFilter(e.target.value)}
            />
          </div>
          <Tooltip content="Copy log">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Copy log"
              onClick={() =>
                navigator.clipboard.writeText(text).then(() => toast.success('Log copied'))
              }
            >
              <Copy aria-hidden="true" />
            </Button>
          </Tooltip>
        </div>
        <pre
          // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable regions must be keyboard-focusable (axe)
          tabIndex={0}
          aria-live={step.status === 'running' ? 'polite' : 'off'}
          className="max-h-[32rem] min-h-40 overflow-auto rounded-md bg-code-bg p-4 font-mono text-xs leading-relaxed text-code-fg"
        >
          {visible.join('\n') ||
            (step.status === 'pending' ? 'This step has not started.' : 'No output.')}
        </pre>
        <button
          type="button"
          className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setDetails((d) => !d)}
          aria-expanded={details}
        >
          {details ? (
            <ChevronDown className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5" aria-hidden="true" />
          )}
          Technical details
        </button>
        {details ? (
          <dl className="grid gap-1 font-mono text-xs text-muted-foreground">
            <div>script sha256 {step.scriptHash ?? '—'}</div>
            <div>input sha256 {step.inputHash ?? '—'}</div>
            <div>attempt {step.attempt}</div>
          </dl>
        ) : null}
      </CardContent>
    </Card>
  );
}

const backLinkClass =
  'mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground';

/** Back to where the run came from: its migration, its server, or the runs list. */
function RunBackLink({ run: r }: { run: RunDetail }) {
  if (r.migrationId) return <MigrationBackLink id={r.migrationId} />;
  if (r.serverId)
    return (
      <Link
        to="/servers/$serverId"
        params={{ serverId: r.serverId }}
        search={{ tab: undefined }}
        className={backLinkClass}
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        {r.serverName ?? 'Server'}
      </Link>
    );
  return (
    <Link to="/runs" className={backLinkClass}>
      <ChevronLeft className="size-4" aria-hidden="true" />
      Runs
    </Link>
  );
}

function MigrationBackLink({ id }: { id: string }) {
  const m = useMigration(id);
  return (
    <Link to="/migrations/$migrationId" params={{ migrationId: id }} className={backLinkClass}>
      <ChevronLeft className="size-4" aria-hidden="true" />
      {m.data?.name ?? 'Migration'}
    </Link>
  );
}

/** What to do next once a migration run has finished or is waiting on an approval. */
function RunNextStep({ run: r }: { run: RunDetail }) {
  if (!r.migrationId) return null;
  const toMigration = (
    <Link to="/migrations/$migrationId" params={{ migrationId: r.migrationId }}>
      Continue migration
      <ArrowRight aria-hidden="true" />
    </Link>
  );
  if (r.state === 'waiting_approval')
    return (
      <Card className="mb-6">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="flex items-center gap-2 text-sm">
            <ClipboardCheck className="size-4 text-muted-foreground" aria-hidden="true" />A step is
            waiting for an approval. The run continues once it is approved.
          </p>
          <Button asChild>
            <Link to="/approvals" search={{ migration: r.migrationId }}>
              Review the approval
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  if (r.state !== 'succeeded') return null;
  return (
    <Card className="mb-6">
      <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="flex items-center gap-2 text-sm">
          <CircleCheck className="size-4 text-healthy" aria-hidden="true" />
          {r.title} finished. The migration page shows what comes next.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" asChild>
            <Link to="/migrations">All migrations</Link>
          </Button>
          <Button asChild>{toMigration}</Button>
        </div>
      </CardContent>
    </Card>
  );
}
