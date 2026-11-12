import type { AuditEvent, Finding } from '@keelson/shared';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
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
} from '@keelson/ui';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { Activity, ChevronLeft, FileSearch, KeyRound, ListChecks, ScrollText } from 'lucide-react';
import { CopyButton, Fact, PolicyBadge } from '../components/common';
import { osLabel } from '../components/os-label';
import { api } from '../lib/api';
import { useFindings, useServer } from '../lib/queries';

const tabs = ['summary', 'findings', 'discovery', 'runs', 'profile', 'activity'] as const;

export default function ServerDetailPage() {
  const { serverId } = useParams({ from: '/app/fleet/$serverId' });
  const { tab } = useSearch({ from: '/app/fleet/$serverId' });
  const navigate = useNavigate({ from: '/fleet/$serverId' });
  const server = useServer(serverId);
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
            to="/fleet"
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
        to="/fleet"
        search={{ q: undefined, status: undefined, add: undefined }}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Fleet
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
                'Host key not pinned'
              )}
            </span>
          </span>
        }
      />
      <Tabs
        value={current}
        onValueChange={(v) => navigate({ search: { tab: v === 'summary' ? undefined : v } })}
      >
        <TabsList>
          <TabsTrigger value="summary">Summary</TabsTrigger>
          <TabsTrigger value="findings">
            Findings{s.openFindings ? ` (${s.openFindings})` : ''}
          </TabsTrigger>
          <TabsTrigger value="discovery">Discovery</TabsTrigger>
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
                <CardTitle>Discovery</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2 text-sm">
                <p>
                  Last read <RelativeTime value={s.lastDiscoveryAt} />
                </p>
                <p className="text-muted-foreground">{s.openFindings} open findings</p>
                {s.hostKeyFingerprint ? (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">Host key pinned</span>
                    <CopyButton value={s.hostKeyFingerprint} label="Copy fingerprint" />
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
        <TabsContent value="findings">
          <FindingsList serverId={s.id} />
        </TabsContent>
        <TabsContent value="discovery">
          <EmptyState
            icon={FileSearch}
            title="No discovery yet"
            description="Run discovery to read this server's system, PHP, web server, database, app and release layout. Discovery never changes the server."
          />
        </TabsContent>
        <TabsContent value="runs">
          <EmptyState
            icon={ListChecks}
            title="No runs on this server"
            description="Operations run on this server show up here with their steps and logs."
          />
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

export function FindingsList({ serverId }: { serverId?: string }) {
  const findings = useFindings({ serverId, status: 'open' });
  if (findings.isLoading) return <Skeleton className="h-32" />;
  const items: Finding[] = findings.data?.items ?? [];
  if (items.length === 0) {
    return (
      <EmptyState
        icon={ListChecks}
        title="No open findings"
        description="Discovery, drift scans and policy checks add findings here when something needs attention."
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
          <p className="text-xs text-muted-foreground">
            {f.source} · <span className="font-mono">{f.rule}</span>
          </p>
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
