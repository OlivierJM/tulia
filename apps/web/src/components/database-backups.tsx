import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  RelativeTime,
  StatusBadge,
} from '@tulia/ui';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api';
import { usePermission } from '../lib/shell-data';
import { formatBytes } from './backups-card';

interface BackupState {
  database: string | null;
  unavailable: string | null;
  pending: { id: string; title: string; awaitingApproval: boolean } | null;
  failedRunId: string | null;
  items: {
    id: string;
    database: string | null;
    sizeBytes: number | null;
    path: string | null;
    sha256: string | null;
    verifiedAt: string | null;
    runId: string | null;
    createdAt: string;
  }[];
}

/** Database dumps kept on a server, with an approved action to make one and a download. */
export function DatabaseBackupsCard({
  serverId,
  serverName,
}: {
  serverId: string;
  serverName: string;
}) {
  const qc = useQueryClient();
  const canRun = usePermission('operations.run');
  const canDownload = usePermission('backups.download');
  const [open, setOpen] = useState(false);
  const state = useQuery({
    queryKey: ['database-backups', serverId],
    queryFn: () => api<BackupState>(`/servers/${serverId}/database-backups`),
    refetchInterval: (q) => (q.state.data?.pending ? 10_000 : false),
  });
  const request = useMutation({
    mutationFn: () => api(`/servers/${serverId}/database-backups`, { body: {} }),
    onSuccess: () => {
      setOpen(false);
      toast.success('Approval requested. The backup runs once it is approved.');
      for (const key of [
        ['database-backups', serverId],
        ['php', serverId],
        ['approvals'],
        ['runs'],
      ])
        qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = state.data;
  return (
    <Card className="md:col-span-2 xl:col-span-3">
      <CardHeader>
        <CardTitle>Database backups</CardTitle>
        <CardDescription>
          Kept on this server until someone deletes them, so download a copy to survive losing the
          server.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {state.isError ? <p className="text-sm text-blocked">{errorMessage(state.error)}</p> : null}
        {d?.pending ? (
          <p className="rounded-md bg-attention-soft px-3 py-2 text-sm text-attention">
            {d.pending.awaitingApproval ? 'Waiting for approval' : 'In progress'}: {d.pending.title}
            .{' '}
            {d.pending.awaitingApproval ? (
              <Link to="/approvals" className="underline">
                Approvals
              </Link>
            ) : null}{' '}
            <Link to="/runs/$runId" params={{ runId: d.pending.id }} className="underline">
              Run
            </Link>
          </p>
        ) : d?.failedRunId ? (
          <p className="text-sm text-blocked">
            The last backup failed.{' '}
            <Link to="/runs/$runId" params={{ runId: d.failedRunId }} className="underline">
              See why
            </Link>
          </p>
        ) : null}
        {d?.unavailable ? (
          <p className="text-sm text-muted-foreground">{d.unavailable}</p>
        ) : canRun && d ? (
          <div>
            <Button
              size="sm"
              variant="secondary"
              disabled={Boolean(d.pending) || request.isPending}
              onClick={() => setOpen(true)}
            >
              Back up database
            </Button>
          </div>
        ) : null}
        {d && d.items.length > 0 ? (
          <ul className="flex flex-col gap-3 text-sm" aria-label="Database backups">
            {d.items.map((b) => (
              <li key={b.id} className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{b.database ?? 'Database'}</span>
                  <span className="inline-flex items-center gap-2">
                    <StatusBadge
                      status={b.verifiedAt ? 'healthy' : 'attention'}
                      label={b.verifiedAt ? 'Verified' : 'Not verified'}
                    />
                    {canDownload && b.verifiedAt ? (
                      <Button size="sm" variant="secondary" asChild>
                        <a href={`/api/v1/database-backups/${b.id}/download`} download>
                          Download
                        </a>
                      </Button>
                    ) : null}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatBytes(b.sizeBytes)} · <RelativeTime value={b.createdAt} />
                  {b.runId ? (
                    <>
                      {' · '}
                      <Link to="/runs/$runId" params={{ runId: b.runId }} className="underline">
                        run
                      </Link>
                    </>
                  ) : null}
                </span>
                <span className="break-all font-mono text-xs text-muted-foreground">
                  {b.path}
                  <br />
                  sha256 {b.sha256}
                </span>
              </li>
            ))}
          </ul>
        ) : d && !d.unavailable ? (
          <p className="text-sm text-muted-foreground">No backups yet.</p>
        ) : null}
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? (
          <DialogContent
            title={`Back up ${d?.database ?? 'database'}`}
            description={`On ${serverName}`}
          >
            <p className="text-sm">
              Dumps the database without locking it, then checks the dump by restoring it into a
              scratch database that is dropped afterwards. This adds load to the server, and Tulia
              refuses if there is not enough free disk space. It needs one approval; then it runs.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button onClick={() => request.mutate()} disabled={request.isPending}>
                Request approval
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </Card>
  );
}
