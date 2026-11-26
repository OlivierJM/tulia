import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  RelativeTime,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@tulia/ui';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api';
import { usePermission } from '../lib/shell-data';

interface PhpBranch {
  branch: string;
  isDefault: boolean;
  servesSite: boolean;
  fpmRunning: boolean;
  allowed: boolean;
  policyReason: string;
}

interface PhpState {
  scannedAt: string | null;
  cliVersion: string | null;
  branches: PhpBranch[];
  pending: {
    id: string;
    state: string;
    title: string;
    planId: string;
    awaitingApproval: boolean;
  } | null;
}

type Action = { action: 'set_default' | 'remove'; version: string };

const copy = {
  set_default: {
    title: (v: string) => `Make PHP ${v} the default`,
    body: (v: string) =>
      `The php command (used by artisan, the scheduler cron and Composer) will run PHP ${v}, and apt will refuse to install any other PHP version. PHP-FPM and nginx are not changed, so the site keeps the PHP it uses. It needs one approval from someone else; then it runs and the server is scanned again.`,
  },
  remove: {
    title: (v: string) => `Remove PHP ${v}`,
    body: (v: string) =>
      `Removes the PHP ${v} packages and their settings. Tulia refuses if the php command or nginx still uses PHP ${v}, or if removing it would remove anything that is not PHP. It needs its own approval with the server name typed; then it runs and the server is scanned again.`,
  },
} as const;

/** PHP branches installed on a server, with approved actions to fix which one runs. */
export function PhpVersionsCard({
  serverId,
  serverName,
}: {
  serverId: string;
  serverName: string;
}) {
  const qc = useQueryClient();
  const canRun = usePermission('operations.run');
  const [confirm, setConfirm] = useState<Action | null>(null);
  const php = useQuery({
    queryKey: ['php', serverId],
    queryFn: () => api<PhpState>(`/servers/${serverId}/php`),
    refetchInterval: (q) => (q.state.data?.pending ? 10_000 : false),
  });
  const request = useMutation({
    mutationFn: (a: Action) =>
      api<{ runId: string; planId: string }>(`/servers/${serverId}/php-actions`, { body: a }),
    onSuccess: () => {
      setConfirm(null);
      toast.success('Approval requested. The change runs once it is approved.');
      qc.invalidateQueries({ queryKey: ['php', serverId] });
      qc.invalidateQueries({ queryKey: ['approvals'] });
      qc.invalidateQueries({ queryKey: ['runs'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = php.data;
  const busy = Boolean(d?.pending) || request.isPending;
  return (
    <Card className="md:col-span-2 xl:col-span-3">
      <CardHeader>
        <CardTitle>PHP versions</CardTitle>
        <CardDescription>
          {d?.scannedAt ? (
            <>
              The php command runs{' '}
              <span className="font-mono">{d.cliVersion ?? 'an unknown version'}</span>. From the
              scan <RelativeTime value={d.scannedAt} />.
            </>
          ) : (
            'Scan this server to see which PHP versions are installed.'
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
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
        ) : null}
        {d && d.branches.length > 0 ? (
          <Table>
            <THead>
              <TR>
                <TH>Version</TH>
                <TH>php command</TH>
                <TH>Site (PHP-FPM)</TH>
                <TH>Policy</TH>
                {canRun ? <TH className="text-right">Actions</TH> : null}
              </TR>
            </THead>
            <TBody>
              {d.branches.map((b) => (
                <TR key={b.branch}>
                  <TD className="font-mono">{b.branch}</TD>
                  <TD>{b.isDefault ? <Badge variant="accent">Default</Badge> : '—'}</TD>
                  <TD>
                    {b.servesSite ? (
                      <Badge variant="accent">Serves the site</Badge>
                    ) : b.fpmRunning ? (
                      'Running, unused'
                    ) : (
                      '—'
                    )}
                  </TD>
                  <TD title={b.policyReason}>
                    {b.allowed ? 'Allowed' : <span className="text-blocked">Not allowed</span>}
                  </TD>
                  {canRun ? (
                    <TD className="text-right">
                      <span className="inline-flex gap-2">
                        {!b.isDefault && b.allowed ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => setConfirm({ action: 'set_default', version: b.branch })}
                          >
                            Make default
                          </Button>
                        ) : null}
                        {!b.isDefault && !b.servesSite ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => setConfirm({ action: 'remove', version: b.branch })}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </span>
                    </TD>
                  ) : null}
                </TR>
              ))}
            </TBody>
          </Table>
        ) : null}
      </CardContent>
      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        {confirm ? (
          <DialogContent
            title={copy[confirm.action].title(confirm.version)}
            description={`On ${serverName}`}
          >
            <p className="text-sm">{copy[confirm.action].body(confirm.version)}</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button onClick={() => request.mutate(confirm)} disabled={request.isPending}>
                Request approval
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </Card>
  );
}
