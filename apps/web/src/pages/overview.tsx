import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { stageLabels } from '@tulia/shared';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  PageHeader,
  RelativeTime,
  Skeleton,
  type Status,
  StatusBadge,
  statusLabel,
} from '@tulia/ui';
import { Server } from 'lucide-react';
import { RunStateBadge } from '../components/run-status';
import { api } from '../lib/api';
import type { RunSummary } from '../lib/runs';

interface Overview {
  servers: { total: number; byStatus: Record<string, number> };
  policy: { byStatus: Record<string, number> };
  findings: { open: number; bySeverity: Record<string, number> };
  migrations: {
    id: string;
    name: string;
    stage: keyof typeof stageLabels | 'done';
    status: Status;
    source: string | null;
    target: string | null;
  }[];
  pendingApprovals: number;
  recentRuns: RunSummary[];
}

const statusOrder: Status[] = ['blocked', 'attention', 'healthy', 'unknown'];
const severities = [
  { key: 'critical', label: 'Critical', bar: 'bg-blocked' },
  { key: 'high', label: 'High', bar: 'bg-blocked/70' },
  { key: 'medium', label: 'Medium', bar: 'bg-attention' },
  { key: 'low', label: 'Low', bar: 'bg-muted-foreground/60' },
  { key: 'info', label: 'Info', bar: 'bg-muted-foreground/30' },
] as const;
const policies = [
  { key: 'non_compliant', label: 'Below the PHP floor or end of life', bar: 'bg-blocked' },
  { key: 'unknown', label: 'Not checked yet', bar: 'bg-muted-foreground/40' },
  { key: 'compliant', label: 'Compliant', bar: 'bg-healthy' },
] as const;

/** One labelled row with a proportional bar; the whole row is the link to the filtered list. */
function BarRow({
  value,
  total,
  bar,
  link,
}: {
  value: number;
  total: number;
  bar: string;
  link: React.ReactNode;
}) {
  return (
    <li className="relative flex flex-col gap-1 rounded-md px-2 py-1.5 hover:bg-muted">
      <span className="flex items-center justify-between gap-2 text-sm">
        {link}
        <span className="tabular-nums text-muted-foreground">{value}</span>
      </span>
      <span className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span
          className={`block h-full rounded-full ${bar}`}
          style={{ width: total ? `${Math.max((value / total) * 100, value ? 4 : 0)}%` : 0 }}
        />
      </span>
      <span className="sr-only">
        {value} of {total}
      </span>
    </li>
  );
}

export default function OverviewPage() {
  const o = useQuery({
    queryKey: ['overview'],
    queryFn: () => api<Overview>('/overview'),
    refetchInterval: 30_000,
  });
  if (o.isLoading)
    return (
      <>
        <PageHeader title="Overview" description="Fleet health at a glance." />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {statusOrder.map((s) => (
            <Skeleton key={s} className="h-28" />
          ))}
        </div>
      </>
    );
  const d = o.data;
  if (!d || d.servers.total === 0)
    return (
      <>
        <PageHeader title="Overview" description="Fleet health at a glance." />
        <EmptyState
          icon={Server}
          title="No servers yet"
          description="Add a server to see its health, findings and PHP policy status here."
          action={
            <Link to="/servers" search={{ add: true }} className="text-accent underline">
              Add a server
            </Link>
          }
        />
      </>
    );
  const rowLink = 'after:absolute after:inset-0 after:content-[""] focus-visible:outline-none';
  return (
    <>
      <PageHeader title="Overview" description="Fleet health at a glance." />
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Servers by status">
        {statusOrder.map((status) => (
          <li key={status}>
            <Link to="/servers" search={{ status }} className="block">
              <Card className="hover:border-border-strong">
                <CardContent className="flex flex-col items-start gap-3 p-5">
                  <StatusBadge status={status} />
                  <p className="text-3xl font-semibold tabular-nums">
                    {d.servers.byStatus[status] ?? 0}
                    <span className="sr-only"> servers {statusLabel[status]}</span>
                  </p>
                </CardContent>
              </Card>
            </Link>
          </li>
        ))}
      </ul>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Open findings</CardTitle>
            <CardDescription>
              {d.findings.open} open across the fleet.{' '}
              <Link to="/findings" className="text-accent underline">
                See all
              </Link>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-1">
              {severities.map((s) => (
                <BarRow
                  key={s.key}
                  value={d.findings.bySeverity[s.key] ?? 0}
                  total={d.findings.open}
                  bar={s.bar}
                  link={
                    <Link to="/findings" search={{ severity: s.key }} className={rowLink}>
                      {s.label}
                    </Link>
                  }
                />
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>PHP security policy</CardTitle>
            <CardDescription>
              Checked daily on every server.{' '}
              <Link to="/policies" className="text-accent underline">
                Floors and rules
              </Link>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-1">
              {policies.map((p) => (
                <BarRow
                  key={p.key}
                  value={d.policy.byStatus[p.key] ?? 0}
                  total={d.servers.total}
                  bar={p.bar}
                  link={
                    <Link to="/servers" search={{ policy: p.key }} className={rowLink}>
                      {p.label}
                    </Link>
                  }
                />
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Approvals</CardTitle>
            <CardDescription>Decisions waiting for an approver.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Link to="/approvals" className="group flex items-baseline gap-2">
              <span className="text-3xl font-semibold tabular-nums">{d.pendingApprovals}</span>
              <span className="text-sm text-muted-foreground group-hover:text-foreground">
                pending {d.pendingApprovals === 1 ? 'approval' : 'approvals'}
              </span>
            </Link>
            <p className="text-xs text-muted-foreground">
              Plans need one approval; each destructive step, the go-live and the rollback need
              their own, with the server name typed.
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Active migrations</CardTitle>
            <CardDescription>Not yet signed off.</CardDescription>
          </CardHeader>
          <CardContent>
            {d.migrations.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                None.{' '}
                <Link to="/migrations/new" className="text-accent underline">
                  Start a migration
                </Link>
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {d.migrations.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="flex min-w-0 flex-col">
                      <Link
                        to="/migrations/$migrationId"
                        params={{ migrationId: m.id }}
                        className="font-medium hover:underline"
                      >
                        {m.name}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        {m.source ?? '?'} → {m.target ?? 'new server'}
                      </span>
                    </span>
                    <span className="flex items-center gap-2 text-sm">
                      <span className="text-muted-foreground">
                        {m.stage === 'done' ? 'Done' : stageLabels[m.stage]}
                      </span>
                      <StatusBadge status={m.status} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Recent runs</CardTitle>
            <CardDescription>
              <Link to="/runs" className="text-accent underline">
                All runs
              </Link>
            </CardDescription>
          </CardHeader>
          <CardContent>
            {d.recentRuns.length === 0 ? (
              <p className="text-sm text-muted-foreground">No runs yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {d.recentRuns.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="flex min-w-0 flex-col">
                      <Link
                        to="/runs/$runId"
                        params={{ runId: r.id }}
                        className="truncate text-sm hover:underline"
                      >
                        {r.title}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        <RelativeTime value={r.createdAt} />
                      </span>
                    </span>
                    <RunStateBadge state={r.state} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
