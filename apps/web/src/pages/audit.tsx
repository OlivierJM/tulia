import type { AuditEvent } from '@keelson/shared';
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  RelativeTime,
  Skeleton,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@keelson/ui';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Download, ScrollText } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { usePermission } from '../lib/shell-data';

export default function AuditPage() {
  const canExport = usePermission('audit.export');
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [filters, setFilters] = useState({ action: '', actor: '' });
  const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
  const events = useInfiniteQuery({
    queryKey: ['audit', filters],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<{ items: AuditEvent[]; nextCursor: string | null }>(
        `/audit-events?limit=50&${params.toString()}${pageParam ? `&cursor=${pageParam}` : ''}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = events.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every sign-in, change and operation, with who did it and when. Entries cannot be edited or deleted."
        actions={
          canExport ? (
            <Button variant="secondary" asChild>
              <a href={`/api/v1/audit-events.csv?${params.toString()}`} download>
                <Download aria-hidden="true" />
                Export CSV
              </a>
            </Button>
          ) : null
        }
      >
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setFilters({ action, actor });
          }}
        >
          <Input
            aria-label="Filter by action"
            placeholder="Action, e.g. server."
            className="w-56"
            value={action}
            onChange={(e) => setAction(e.target.value)}
          />
          <Input
            aria-label="Filter by actor"
            placeholder="Actor email"
            className="w-56"
            value={actor}
            onChange={(e) => setActor(e.target.value)}
          />
          <Button type="submit" variant="secondary">
            Filter
          </Button>
        </form>
      </PageHeader>
      {events.isLoading ? (
        <Skeleton className="h-64" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={ScrollText}
          title="No events match"
          description="Try a broader filter. Every action in Keelson is recorded here."
        />
      ) : (
        <>
          <Table>
            <caption className="sr-only">Audit events</caption>
            <THead>
              <tr>
                <TH>When</TH>
                <TH>Actor</TH>
                <TH>Action</TH>
                <TH className="hidden md:table-cell">Target</TH>
                <TH className="hidden lg:table-cell">Details</TH>
              </tr>
            </THead>
            <TBody>
              {items.map((e) => (
                <TR key={e.id}>
                  <TD className="whitespace-nowrap text-muted-foreground">
                    <RelativeTime value={e.at} />
                  </TD>
                  <TD>{e.actorLabel}</TD>
                  <TD className="font-mono text-xs">{e.action}</TD>
                  <TD className="hidden text-xs text-muted-foreground md:table-cell">
                    {e.targetType ?? '—'}
                  </TD>
                  <TD className="hidden max-w-sm truncate font-mono text-xs text-muted-foreground lg:table-cell">
                    {Object.keys(e.metadata).length ? JSON.stringify(e.metadata) : ''}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
          {events.hasNextPage ? (
            <div className="mt-4 flex justify-center">
              <Button
                variant="secondary"
                onClick={() => events.fetchNextPage()}
                disabled={events.isFetchingNextPage}
              >
                {events.isFetchingNextPage ? 'Loading…' : 'Load older events'}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
