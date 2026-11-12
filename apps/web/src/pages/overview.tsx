import {
  Card,
  CardContent,
  EmptyState,
  PageHeader,
  Skeleton,
  type Status,
  StatusBadge,
  statusLabel,
} from '@keelson/ui';
import { Link } from '@tanstack/react-router';
import { Server } from 'lucide-react';
import { useServers } from '../lib/queries';

const order: Status[] = ['blocked', 'attention', 'healthy', 'unknown'];

export default function OverviewPage() {
  const servers = useServers();
  const items = servers.data?.items ?? [];
  return (
    <>
      <PageHeader title="Overview" description="Fleet health at a glance." />
      {servers.isLoading ? (
        <Skeleton className="h-28" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Server}
          title="No servers yet"
          description="Add a server to see its health, findings and PHP policy status here."
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {order.map((status) => (
            <li key={status}>
              <Link to="/fleet" search={{ status }} className="block">
                <Card className="hover:border-border-strong">
                  <CardContent className="flex flex-col gap-3 p-5">
                    <StatusBadge status={status} />
                    <p className="text-3xl font-semibold tabular-nums">
                      {items.filter((s) => s.status === status).length}
                      <span className="sr-only"> servers {statusLabel[status]}</span>
                    </p>
                  </CardContent>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
