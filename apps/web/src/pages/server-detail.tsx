import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import type { AuditEvent, DiscoveryData, Finding, Severity } from '@tulia/shared';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorNotice,
  PageHeader,
  RelativeTime,
  SeverityBadge,
  Skeleton,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@tulia/ui';
import {
  Activity,
  ChevronLeft,
  Download,
  FileSearch,
  KeyRound,
  ListChecks,
  ScanSearch,
  ScrollText,
  Upload,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { AddServerFlow, UploadReport } from '../components/add-server';
import { ExplainFinding } from '../components/advice-panel';
import { CopyButton, Fact, PolicyBadge } from '../components/common';
import { DatabaseBackupsCard } from '../components/database-backups';
import { DiscoveryView } from '../components/discovery-view';
import { osLabel } from '../components/os-label';
import { PhpVersionsCard } from '../components/php-versions';
import { duration, RunStateBadge } from '../components/run-status';
import { api, errorMessage } from '../lib/api';
import { useFindings, useServer } from '../lib/queries';
import { useRuns } from '../lib/runs';
import { usePermission } from '../lib/shell-data';

const tabs = ['summary', 'findings', 'discovery', 'runs', 'profile', 'activity'] as const;

export default function ServerDetailPage() {
  const { serverId } = useParams({ from: '/app/servers/$serverId' });
  const { tab } = useSearch({ from: '/app/servers/$serverId' });
  const navigate = useNavigate({ from: '/servers/$serverId' });
  const server = useServer(serverId);
  const qc = useQueryClient();
  const canRun = usePermission('operations.run');
  const canWrite = usePermission('servers.write');
  const [dialog, setDialog] = useState<'pin' | 'upload' | null>(null);
  const discover = useMutation({
    mutationFn: () => api<{ runId: string }>(`/servers/${serverId}/discover`, { body: {} }),
    onSuccess: (r) => {
      toast.success('Scan started');
      qc.invalidateQueries({ queryKey: ['runs'] });
      navigate({ to: '/runs/$runId', params: { runId: r.runId } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const current = tabs.includes(tab as (typeof tabs)[number]) ? (tab as string) : 'summary';

  if (server.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (server.isError || !server.data) {
    return (
      <ErrorNotice
        title="This server could not be loaded"
        happened={server.error?.message ?? 'It may have been removed.'}
        next={
          <Link
            to="/servers"
            search={{ q: undefined, status: undefined, add: undefined }}
            className="underline"
          >
            Back to the fleet
          </Link>
        }
      />
    );
  }
  const s = server.data;
  return (
    <>
      <Link
        to="/servers"
        search={{ q: undefined, status: undefined, add: undefined }}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Servers
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {s.name}
            <StatusBadge status={s.status} />
          </span>
        }
        description={
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            <span className="font-mono">{s.publicIp ?? s.host}</span>
            <span>{s.region ?? 'Region unknown'}</span>
            <span className="inline-flex items-center gap-1">
              <KeyRound className="size-3.5" aria-hidden="true" />
              {s.hostKeyFingerprint ? (
                <span className="font-mono text-xs">{s.hostKeyFingerprint}</span>
              ) : (
                'Identity not confirmed'
              )}
            </span>
          </span>
        }
        actions={
          <>
            {canWrite ? (
              <Button variant="secondary" onClick={() => setDialog('upload')}>
                <Upload aria-hidden="true" />
                Upload report
              </Button>
            ) : null}
            {s.hostKeyPinnedAt ? (
              canRun ? (
                <Button onClick={() => discover.mutate()} disabled={discover.isPending}>
                  <ScanSearch aria-hidden="true" />
                  Scan server
                </Button>
              ) : null
            ) : canWrite ? (
              <Button onClick={() => setDialog('pin')}>
                <KeyRound aria-hidden="true" />
                Confirm server identity
              </Button>
            ) : null}
          </>
        }
      />
      <Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
        {dialog === 'upload' ? (
          <DialogContent
            side="right"
            title="Upload a scan report"
            description="Read-only facts from tulia-discover.sh, for servers Tulia cannot reach yet."
          >
            <UploadReport
              server={s}
              onDone={() => {
                setDialog(null);
                toast.success('Report uploaded');
                qc.invalidateQueries({ queryKey: ['discovery', s.id] });
                qc.invalidateQueries({ queryKey: ['findings'] });
              }}
            />
          </DialogContent>
        ) : dialog === 'pin' ? (
          <DialogContent
            side="right"
            title="Connect to this server"
            description="Confirm the server's identity, add a key and scan it."
          >
            <AddServerFlow
              startAt={1}
              existing={s}
              onDone={({ runId }) => {
                setDialog(null);
                if (runId) navigate({ to: '/runs/$runId', params: { runId } });
              }}
            />
          </DialogContent>
        ) : null}
      </Dialog>
      <Tabs
        value={current}
        onValueChange={(v) => navigate({ search: { tab: v === 'summary' ? undefined : v } })}
      >
        <TabsList>
          <TabsTrigger value="summary">Summary</TabsTrigger>
          <TabsTrigger value="findings">
            Issues{s.openFindings ? ` (${s.openFindings})` : ''}
          </TabsTrigger>
          <TabsTrigger value="discovery">Scan results</TabsTrigger>
          <TabsTrigger value="runs">Runs</TabsTrigger>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="summary">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle>Machine</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="grid grid-cols-2 gap-4">
                  <Fact label="Operating system">{osLabel(s.osFamily)}</Fact>
                  <Fact label="Blueprint">{s.blueprint}</Fact>
                  <Fact label="Bundle">{s.bundle}</Fact>
                  <Fact label="Zone">{s.availabilityZone}</Fact>
                  <Fact label="Static IP">{s.staticIpName}</Fact>
                  <Fact label="SSH">
                    {s.sshUser ? `${s.sshUser}@${s.host}:${s.port}` : `${s.host}:${s.port}`}
                  </Fact>
                </dl>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>PHP</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <p className="font-mono text-2xl">{s.phpVersion ?? '—'}</p>
                <PolicyBadge policy={s.policyStatus} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Scan results</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2 text-sm">
                <p>
                  Last read <RelativeTime value={s.lastDiscoveryAt} />
                </p>
                <p className="text-muted-foreground">{s.openFindings} open issues</p>
                {s.hostKeyFingerprint ? (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">Identity confirmed</span>
                    <CopyButton value={s.hostKeyFingerprint} label="Copy fingerprint" />
                  </div>
                ) : null}
              </CardContent>
            </Card>
            <PhpVersionsCard serverId={s.id} serverName={s.name} />
            <DatabaseBackupsCard serverId={s.id} serverName={s.name} />
          </div>
        </TabsContent>
        <TabsContent value="findings">
          <FindingsList serverId={s.id} />
        </TabsContent>
        <TabsContent value="discovery">
          <DiscoveryTab serverId={s.id} />
        </TabsContent>
        <TabsContent value="runs">
          <ServerRuns serverId={s.id} />
        </TabsContent>
        <TabsContent value="profile">
          <EmptyState
            icon={ListChecks}
            title="No profile assigned"
            description="A server profile describes how this server should be built. Profiles are assigned when you plan a migration."
          />
        </TabsContent>
        <TabsContent value="activity">
          <ActivityList targetId={s.id} />
        </TabsContent>
      </Tabs>
    </>
  );
}

const severityFilters: (Severity | undefined)[] = [undefined, 'critical', 'high', 'medium', 'low'];

export function FindingsList({
  serverId,
  initialSeverity,
  onSeverityChange,
}: {
  serverId?: string;
  initialSeverity?: Severity;
  onSeverityChange?: (s: Severity | undefined) => void;
}) {
  const [severity, setSeverityState] = useState<Severity | undefined>(initialSeverity);
  const setSeverity = (s: Severity | undefined) => {
    setSeverityState(s);
    onSeverityChange?.(s);
  };
  const findings = useFindings({ serverId, status: 'open', severity });
  const csv = new URLSearchParams(
    Object.entries({ serverId, status: 'open', severity }).filter(([, v]) => v) as [
      string,
      string,
    ][],
  ).toString();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <fieldset className="flex flex-wrap gap-1">
          <legend className="sr-only">Filter by severity</legend>
          {severityFilters.map((sv) => (
            <Button
              key={sv ?? 'all'}
              size="sm"
              variant={severity === sv ? 'secondary' : 'ghost'}
              aria-pressed={severity === sv}
              onClick={() => setSeverity(sv)}
            >
              {sv ? sv.charAt(0).toUpperCase() + sv.slice(1) : 'All'}
            </Button>
          ))}
        </fieldset>
        <Button size="sm" variant="secondary" asChild>
          <a href={`/api/v1/findings.csv?${csv}`} download>
            <Download aria-hidden="true" />
            Export CSV
          </a>
        </Button>
      </div>
      {findings.isLoading ? (
        <Skeleton className="h-32" />
      ) : (
        <FindingItems items={findings.data?.items ?? []} showServer={!serverId} />
      )}
    </div>
  );
}

function FindingItems({ items, showServer }: { items: Finding[]; showServer?: boolean }) {
  if (items.length === 0) {
    return (
      <EmptyState
        icon={ListChecks}
        title="No open issues"
        description="Scans, setup checks and policy checks add issues here when something needs attention."
      />
    );
  }
  return (
    <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface-raised">
      {items.map((f) => (
        <li key={f.id} className="flex flex-col gap-1 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={f.severity} />
            <span className="font-medium">{f.title}</span>
            {f.blocking ? <span className="text-xs text-blocked">Blocks plan approval</span> : null}
          </div>
          <p className="text-sm text-muted-foreground">{f.message}</p>
          <Evidence evidence={f.evidence} />
          <p className="text-xs text-muted-foreground">
            {showServer && f.serverName ? `${f.serverName} · ` : ''}
            {f.source} · <span className="font-mono">{f.rule}</span>
          </p>
          <ExplainFinding findingId={f.id} />
        </li>
      ))}
    </ul>
  );
}

function ActivityList({ targetId }: { targetId: string }) {
  const events = useQuery({
    queryKey: ['audit', { targetId }],
    queryFn: () => api<{ items: AuditEvent[] }>(`/audit-events?targetId=${targetId}&limit=50`),
  });
  const items = events.data?.items ?? [];
  if (events.isLoading) return <Skeleton className="h-32" />;
  if (items.length === 0)
    return (
      <EmptyState
        icon={Activity}
        title="No activity yet"
        description="Changes and operations on this server are recorded here."
      />
    );
  return (
    <ol className="flex flex-col gap-3">
      {items.map((e) => (
        <li key={e.id} className="flex items-start gap-3 text-sm">
          <ScrollText className="mt-0.5 size-4 text-muted-foreground" aria-hidden="true" />
          <span className="flex-1">
            <span className="font-medium">{e.actorLabel}</span>{' '}
            <span className="font-mono text-xs">{e.action}</span>
          </span>
          <span className="text-muted-foreground">
            <RelativeTime value={e.at} />
          </span>
        </li>
      ))}
    </ol>
  );
}

function Evidence({ evidence }: { evidence: Record<string, unknown> }) {
  const items =
    (evidence.items as
      | { file?: string; line?: number; text?: string; keys?: string[] }[]
      | undefined) ?? [];
  if (items.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-col gap-1 rounded-md bg-muted p-2 font-mono text-xs">
      {items.slice(0, 6).map((e, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: evidence has no stable id
        <li key={i} className="break-all">
          {e.file ? `${e.file}${e.line ? `:${e.line}` : ''}` : ''}{' '}
          {e.keys ? `keys: ${e.keys.join(', ')}` : ''}{' '}
          {e.text ? <span className="text-muted-foreground">{e.text}</span> : null}
        </li>
      ))}
      {items.length > 6 ? (
        <li className="text-muted-foreground">and {items.length - 6} more</li>
      ) : null}
    </ul>
  );
}

function DiscoveryTab({ serverId }: { serverId: string }) {
  const q = useQuery({
    queryKey: ['discovery', serverId],
    queryFn: () =>
      api<{
        latest: { version: number; source: string; createdAt: string; data: DiscoveryData } | null;
      }>(`/servers/${serverId}/discovery`),
  });
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (!q.data?.latest) {
    return (
      <EmptyState
        icon={FileSearch}
        title="No scan yet"
        description="Scan this server to read its system, PHP, web server, database, app and release layout. A scan never changes the server."
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Version {q.data.latest.version} ·{' '}
        {q.data.latest.source === 'upload' ? 'uploaded report' : 'read over SSH'} ·{' '}
        <RelativeTime value={q.data.latest.createdAt} />
      </p>
      <DiscoveryView data={q.data.latest.data} />
    </div>
  );
}

function ServerRuns({ serverId }: { serverId: string }) {
  const runs = useRuns({ serverId });
  const items = runs.data?.items ?? [];
  if (runs.isLoading) return <Skeleton className="h-32" />;
  if (items.length === 0)
    return (
      <EmptyState
        icon={ListChecks}
        title="No runs on this server"
        description="Operations run on this server show up here with their steps and logs."
      />
    );
  return (
    <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface-raised">
      {items.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
          <Link
            to="/runs/$runId"
            params={{ runId: r.id }}
            className="flex-1 font-medium hover:text-accent hover:underline"
          >
            {r.title}
          </Link>
          <RunStateBadge state={r.state} />
          <span className="text-muted-foreground">
            <RelativeTime value={r.createdAt} />{' '}
            {r.startedAt ? `· ${duration(r.startedAt, r.finishedAt)}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}
