import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Skeleton,
  Textarea,
} from '@keelson/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FormError } from '../../components/common';
import { TotpEnrollment } from '../../components/totp-enrollment';
import { api, errorMessage } from '../../lib/api';
import { keys, useSession } from '../../lib/queries';
import { usePermission } from '../../lib/shell-data';

export interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
  isDemo: boolean;
  settings: {
    remoteAllowlist: string[];
    approvalTtlHours: number;
    notifications: { emailRecipients: string[]; events: string[] };
  };
}

export function useWorkspace() {
  return useQuery({ queryKey: ['workspace'], queryFn: () => api<WorkspaceInfo>('/workspace') });
}

export function WorkspaceSettings() {
  const ws = useWorkspace();
  const session = useSession();
  const canManage = usePermission('workspace.manage');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [allowlist, setAllowlist] = useState('');
  const [ttl, setTtl] = useState('72');
  useEffect(() => {
    if (ws.data) {
      setName(ws.data.name);
      setAllowlist(ws.data.settings.remoteAllowlist.join('\n'));
      setTtl(String(ws.data.settings.approvalTtlHours));
    }
  }, [ws.data]);
  const save = useMutation({
    mutationFn: () =>
      api('/workspace', {
        method: 'PATCH',
        body: {
          name,
          remoteAllowlist: allowlist.split(/\s+/).filter(Boolean),
          approvalTtlHours: Number(ttl),
        },
      }),
    onSuccess: () => {
      toast.success('Workspace saved');
      qc.invalidateQueries({ queryKey: ['workspace'] });
      qc.invalidateQueries({ queryKey: keys.session });
    },
  });
  if (ws.isLoading) return <Skeleton className="h-64" />;
  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
      <Card>
        <CardHeader>
          <CardTitle>Workspace</CardTitle>
          <CardDescription>
            Remote operations only run against hosts on the allowlist, and only when
            KEELSON_ALLOW_REMOTE=1.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <Field label="Name">
              {(p) => (
                <Input
                  {...p}
                  disabled={!canManage}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </Field>
            <Field label="Remote host allowlist" hint="One host or IP per line.">
              {(p) => (
                <Textarea
                  {...p}
                  disabled={!canManage}
                  value={allowlist}
                  onChange={(e) => setAllowlist(e.target.value)}
                />
              )}
            </Field>
            <Field label="Approvals expire after (hours)">
              {(p) => (
                <Input
                  {...p}
                  className="w-32"
                  inputMode="numeric"
                  disabled={!canManage}
                  value={ttl}
                  onChange={(e) => setTtl(e.target.value)}
                />
              )}
            </Field>
            <FormError message={save.error ? errorMessage(save.error) : null} />
            {canManage ? (
              <div>
                <Button type="submit" disabled={save.isPending}>
                  Save changes
                </Button>
              </div>
            ) : null}
          </form>
        </CardContent>
      </Card>
      <div className="flex flex-col gap-4">
        <h2 className="text-sm font-semibold">Your account</h2>
        {session.data?.user.totpEnabled ? (
          <p className="text-sm text-muted-foreground">
            Two-factor authentication is on for {session.data.user.email}.
          </p>
        ) : (
          <TotpEnrollment />
        )}
      </div>
    </div>
  );
}
