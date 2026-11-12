import {
  EmptyState,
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
import { Link } from '@tanstack/react-router';
import { Activity } from 'lucide-react';
import { duration, RunStateBadge } from '../components/run-status';
import { useRuns } from '../lib/runs';

export default function RunsPage() {
  const runs = useRuns();
  const items = runs.data?.items ?? [];
  return (
    <>
      <PageHeader
        title="Runs"
        description="Every discovery, operation and workflow Keelson has run, newest first."
      />
      {runs.isLoading ? (
        <Skeleton className="h-64" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Activity}
          title="No runs yet"
          description="Run discovery on a server to see its steps and logs here."
        />
      ) : (
        <Table>
          <caption className="sr-only">Runs</caption>
          <THead>
            <tr>
              <TH>Run</TH>
              <TH>State</TH>
              <TH className="hidden md:table-cell">Server</TH>
              <TH className="hidden md:table-cell">Started</TH>
              <TH className="hidden lg:table-cell">Duration</TH>
            </tr>
          </THead>
          <TBody>
            {items.map((r) => (
              <TR key={r.id}>
                <TD>
                  <Link
                    to="/runs/$runId"
                    params={{ runId: r.id }}
                    className="font-medium hover:text-accent hover:underline"
                  >
                    {r.title}
                  </Link>
                </TD>
                <TD>
                  <RunStateBadge state={r.state} />
                </TD>
                <TD className="hidden md:table-cell">{r.serverName ?? '—'}</TD>
                <TD className="hidden text-muted-foreground md:table-cell">
                  <RelativeTime value={r.startedAt ?? r.createdAt} />
                </TD>
                <TD className="hidden text-muted-foreground lg:table-cell">
                  {duration(r.startedAt, r.finishedAt)}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </>
  );
}
