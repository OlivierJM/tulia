import { Button, Card, CardContent, Skeleton, StatusBadge } from '@keelson/ui';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import { usePermission } from '../../lib/shell-data';

interface DoctorCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  message: string;
  fix?: string;
}

export function SystemSettings() {
  const canManage = usePermission('workspace.manage');
  const doctor = useQuery({
    queryKey: ['doctor'],
    queryFn: () => api<{ version: string; checks: DoctorCheck[] }>('/system/doctor'),
    enabled: canManage,
  });
  if (!canManage)
    return (
      <p className="text-sm text-muted-foreground">Only owners and admins can see system checks.</p>
    );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          The same checks as <code className="font-mono">keelson doctor</code>. Version{' '}
          {doctor.data?.version ?? '…'}.
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => doctor.refetch()}
          disabled={doctor.isFetching}
        >
          <RefreshCw aria-hidden="true" />
          Run checks again
        </Button>
      </div>
      {doctor.isLoading ? (
        <Skeleton className="h-48" />
      ) : (
        <Card>
          <CardContent className="p-0">
            <ul className="divide-y divide-border">
              {(doctor.data?.checks ?? []).map((c) => (
                <li key={c.name} className="flex flex-wrap items-start gap-3 p-4">
                  <StatusBadge
                    status={
                      c.status === 'ok' ? 'healthy' : c.status === 'warn' ? 'attention' : 'blocked'
                    }
                    label={c.status === 'ok' ? 'OK' : c.status === 'warn' ? 'Check' : 'Failing'}
                  />
                  <span className="min-w-40 font-medium">{c.name}</span>
                  <span className="flex-1 text-sm">
                    {c.message}
                    {c.fix && c.status !== 'ok' ? (
                      <span className="block text-muted-foreground">{c.fix}</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
