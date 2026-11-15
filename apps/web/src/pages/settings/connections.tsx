import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Connection } from '@tulia/shared';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  RelativeTime,
  StatusBadge,
} from '@tulia/ui';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  AwsConnectForm,
  GitHubConnectForm,
  SlackConnectForm,
} from '../../components/connect-forms';
import { api, errorMessage } from '../../lib/api';
import { keys, useConnections } from '../../lib/queries';
import { usePermission } from '../../lib/shell-data';

const meta = {
  aws: {
    title: 'AWS Lightsail',
    description: 'Reads instances and bundles; moves the static IP at go-live.',
  },
  github: {
    title: 'GitHub',
    description:
      'Deploy variables and secrets, test deploy dispatch, the deploy script pull request.',
  },
  slack: {
    title: 'Slack',
    description: 'Approval requests, failed runs, test deploy results and go-live updates.',
  },
} as const;

function ConnectionCard({
  kind,
  connection,
}: {
  kind: keyof typeof meta;
  connection?: Connection;
}) {
  const [editing, setEditing] = useState(false);
  const canManage = usePermission('connections.manage');
  const qc = useQueryClient();
  const test = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; message: string }>(`/connections/${kind}/test`, { method: 'POST' }),
    onSuccess: (r) => {
      (r.ok ? toast.success : toast.error)(r.message);
      qc.invalidateQueries({ queryKey: keys.connections });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const status = !connection
    ? 'unknown'
    : connection.status === 'connected'
      ? 'healthy'
      : 'blocked';
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <CardTitle>{meta[kind].title}</CardTitle>
          <CardDescription>{meta[kind].description}</CardDescription>
        </div>
        <StatusBadge
          status={status}
          label={
            !connection
              ? 'Not connected'
              : connection.status === 'connected'
                ? 'Connected'
                : 'Failed'
          }
        />
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {connection ? (
          <p className="text-sm text-muted-foreground">
            {connection.lastTestMessage}{' '}
            {connection.lastTestedAt ? (
              <>
                · tested <RelativeTime value={connection.lastTestedAt} />
              </>
            ) : null}
          </p>
        ) : null}
        {canManage ? (
          editing ? (
            kind === 'aws' ? (
              <AwsConnectForm onSaved={() => setEditing(false)} />
            ) : kind === 'github' ? (
              <GitHubConnectForm onSaved={() => setEditing(false)} />
            ) : (
              <SlackConnectForm />
            )
          ) : (
            <div className="flex gap-2">
              <Button
                variant={connection ? 'secondary' : 'primary'}
                size="sm"
                onClick={() => setEditing(true)}
              >
                {connection ? 'Replace credentials' : 'Connect'}
              </Button>
              {connection ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={test.isPending}
                  onClick={() => test.mutate()}
                >
                  {test.isPending ? 'Testing…' : 'Test connection'}
                </Button>
              ) : null}
            </div>
          )
        ) : null}
      </CardContent>
    </Card>
  );
}

export function ConnectionsSettings() {
  const connections = useConnections().data?.items ?? [];
  return (
    <div className="grid gap-4">
      {(['aws', 'github', 'slack'] as const).map((kind) => (
        <ConnectionCard
          key={kind}
          kind={kind}
          connection={connections.find((c) => c.kind === kind)}
        />
      ))}
    </div>
  );
}
