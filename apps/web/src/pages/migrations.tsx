import { stageLabels, stages } from '@keelson/shared';
import { Badge, Button, EmptyState, PageHeader, Skeleton } from '@keelson/ui';
import { Link } from '@tanstack/react-router';
import { ArrowRightLeft, Plus } from 'lucide-react';
import { useMigrations } from '../lib/migrations';
import { usePermission } from '../lib/shell-data';

export default function MigrationsPage() {
  const migrations = useMigrations();
  const canWrite = usePermission('migrations.write');
  const items = migrations.data?.items ?? [];
  return (
    <>
      <PageHeader
        title="Migrations"
        description="Move an app from a source server to a target server, with a reviewed plan, rehearsals and a rehearsed rollback."
        actions={
          canWrite ? (
            <Button asChild>
              <Link to="/migrations/new">
                <Plus aria-hidden="true" />
                New migration
              </Link>
            </Button>
          ) : null
        }
      />
      {migrations.isLoading ? (
        <Skeleton className="h-40" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={ArrowRightLeft}
          title="No migrations yet"
          description="Start one to plan a move from a Bitnami server to a clean Nginx server. Nothing changes until a plan is approved."
          action={
            canWrite ? (
              <Button asChild>
                <Link to="/migrations/new">New migration</Link>
              </Button>
            ) : null
          }
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((m) => {
            const idx = m.stage === 'done' ? stages.length : stages.indexOf(m.stage);
            const pct = Math.round((idx / stages.length) * 100);
            return (
              <li key={m.id}>
                <Link
                  to="/migrations/$migrationId"
                  params={{ migrationId: m.id }}
                  className="block rounded-md border border-border bg-surface-raised p-4 hover:border-border-strong"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{m.name}</span>
                    <span className="flex items-center gap-2 text-sm text-muted-foreground">
                      {m.pendingApprovals > 0 ? (
                        <Badge variant="cutover">{m.pendingApprovals} waiting for approval</Badge>
                      ) : null}
                      {m.stage === 'done' ? 'Done' : stageLabels[m.stage]}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {m.sourceName ?? '?'} → {m.targetName ?? 'new server'}
                  </p>
                  <div
                    className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-label={`${m.name} progress`}
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
