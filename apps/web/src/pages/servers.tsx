import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { Server } from '@tulia/shared';
import {
  Badge,
  Button,
  cn,
  Dialog,
  DialogContent,
  EmptyState,
  Input,
  PageHeader,
  RelativeTime,
  Skeleton,
  type Status,
  StatusBadge,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@tulia/ui';
import { Plus, Rows3, Rows4, Search, Server as ServerIcon } from 'lucide-react';
import { useState } from 'react';
import { AddServerFlow } from '../components/add-server';
import { PolicyBadge } from '../components/common';
import { osLabel } from '../components/os-label';
import { useServers } from '../lib/queries';
import { usePermission } from '../lib/shell-data';
import { useDensity } from '../lib/theme';
import { BulkDiscoverButton } from './servers-bulk';

const statusFilters: { value: Status | undefined; label: string }[] = [
  { value: undefined, label: 'All' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'healthy', label: 'Healthy' },
  { value: 'unknown', label: 'Unknown' },
];

export default function ServersPage() {
  const search = useSearch({ from: '/app/servers' });
  const navigate = useNavigate({ from: '/servers' });
  const canWrite = usePermission('servers.write');
  const { density, setDensity } = useDensity();
  const [q, setQ] = useState(search.q ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const servers = useServers({ q: search.q, status: search.status });
  const items = (servers.data?.items ?? []).filter(
    (s) => !search.policy || s.policyStatus === search.policy,
  );

  const setSearch = (patch: Partial<typeof search>) =>
    navigate({ search: (s) => ({ ...s, ...patch }) });
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <PageHeader
        title="Servers"
        description="Every server in this workspace, its PHP policy status and open findings."
        actions={
          canWrite ? (
            <Button onClick={() => setSearch({ add: true })}>
              <Plus aria-hidden="true" />
              Add server
            </Button>
          ) : null
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <search className="w-full max-w-xs">
            <form
              className="relative w-full"
              onSubmit={(e) => {
                e.preventDefault();
                setSearch({ q: q || undefined });
              }}
            >
              <Search
                className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                aria-label="Search servers"
                placeholder="Search name, IP or region"
                className="pl-8"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </form>
          </search>
          <fieldset className="flex flex-wrap gap-1">
            <legend className="sr-only">Filter by status</legend>
            {statusFilters.map((f) => (
              <Button
                key={f.label}
                size="sm"
                variant={search.status === f.value ? 'secondary' : 'ghost'}
                aria-pressed={search.status === f.value}
                onClick={() => setSearch({ status: f.value })}
              >
                {f.label}
              </Button>
            ))}
          </fieldset>
          {search.policy ? (
            <Button size="sm" variant="secondary" onClick={() => setSearch({ policy: undefined })}>
              PHP policy: {search.policy.replace('_', ' ')}
              <span aria-hidden="true">×</span>
              <span className="sr-only">(clear this filter)</span>
            </Button>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            {canWrite ? (
              <BulkDiscoverButton serverIds={[...selected]} onDone={() => setSelected(new Set())} />
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              aria-label={density === 'compact' ? 'Comfortable rows' : 'Compact rows'}
              onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
            >
              {density === 'compact' ? <Rows3 aria-hidden="true" /> : <Rows4 aria-hidden="true" />}
            </Button>
          </div>
        </div>
      </PageHeader>

      {servers.isLoading ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={ServerIcon}
          title={search.q || search.status || search.policy ? 'No servers match' : 'No servers yet'}
          description={
            search.q || search.status || search.policy
              ? 'Try a different search or clear the filters.'
              : 'Add a server to discover its real state, find drift and check PHP against the security policy.'
          }
          action={
            search.q || search.status || search.policy ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setQ('');
                  setSearch({ q: undefined, status: undefined, policy: undefined });
                }}
              >
                Clear filters
              </Button>
            ) : canWrite ? (
              <Button onClick={() => setSearch({ add: true })}>Add server</Button>
            ) : null
          }
        />
      ) : (
        <div className="group" data-density={density}>
          <Table>
            <caption className="sr-only">Servers</caption>
            <THead>
              <tr>
                {canWrite ? (
                  <TH className="w-10">
                    <input
                      type="checkbox"
                      aria-label="Select all servers"
                      className="size-4 accent-[var(--accent)]"
                      checked={selected.size === items.length && items.length > 0}
                      onChange={(e) =>
                        setSelected(e.target.checked ? new Set(items.map((s) => s.id)) : new Set())
                      }
                    />
                  </TH>
                ) : null}
                <TH>Server</TH>
                <TH>Status</TH>
                <TH className="hidden lg:table-cell">Region</TH>
                <TH className="hidden md:table-cell">OS</TH>
                <TH>PHP</TH>
                <TH className="hidden lg:table-cell">Last discovery</TH>
                <TH className="text-right">Findings</TH>
                <TH className="hidden xl:table-cell">Tags</TH>
              </tr>
            </THead>
            <TBody>
              {items.map((s) => (
                <ServerRow
                  key={s.id}
                  server={s}
                  selectable={canWrite}
                  selected={selected.has(s.id)}
                  onToggle={() => toggle(s.id)}
                />
              ))}
            </TBody>
          </Table>
        </div>
      )}

      <Dialog
        open={Boolean(search.add)}
        onOpenChange={(open) => setSearch({ add: open ? true : undefined })}
      >
        <DialogContent
          side="right"
          title="Add server"
          description="Register a server so Tulia can read it. Nothing on the server changes."
        >
          <AddServerFlow
            onDone={({ server, runId }) =>
              runId
                ? navigate({ to: '/runs/$runId', params: { runId } })
                : navigate({
                    to: '/servers/$serverId',
                    params: { serverId: server.id },
                    search: { tab: undefined },
                  })
            }
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

function ServerRow({
  server: s,
  selectable,
  selected,
  onToggle,
}: {
  server: Server;
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
}) {
  return (
    <TR className={cn(selected && 'bg-accent-soft/50')}>
      {selectable ? (
        <TD>
          <input
            type="checkbox"
            aria-label={`Select ${s.name}`}
            className="size-4 accent-[var(--accent)]"
            checked={selected}
            onChange={onToggle}
          />
        </TD>
      ) : null}
      <TD>
        <Link
          to="/servers/$serverId"
          params={{ serverId: s.id }}
          search={{ tab: undefined }}
          className="font-medium hover:text-accent hover:underline"
        >
          {s.name}
        </Link>
        <span className="block font-mono text-xs text-muted-foreground">
          {s.publicIp ?? s.host}
        </span>
      </TD>
      <TD>
        <StatusBadge status={s.status} />
      </TD>
      <TD className="hidden whitespace-nowrap lg:table-cell">{s.region ?? '—'}</TD>
      <TD className="hidden md:table-cell">{osLabel(s.osFamily)}</TD>
      <TD>
        <span className="flex flex-col items-start gap-1">
          <span className="font-mono text-xs">{s.phpVersion ?? '—'}</span>
          <PolicyBadge policy={s.policyStatus} />
        </span>
      </TD>
      <TD className="hidden text-muted-foreground lg:table-cell">
        <RelativeTime value={s.lastDiscoveryAt} />
      </TD>
      <TD className="text-right tabular-nums">
        {s.openFindings > 0 ? (
          <Link
            to="/servers/$serverId"
            params={{ serverId: s.id }}
            search={{ tab: 'findings' }}
            className="hover:underline"
          >
            {s.openFindings}
          </Link>
        ) : (
          <span className="text-muted-foreground">0</span>
        )}
      </TD>
      <TD className="hidden xl:table-cell">
        <span className="flex flex-wrap gap-1">
          {s.tags.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </span>
      </TD>
    </TR>
  );
}
