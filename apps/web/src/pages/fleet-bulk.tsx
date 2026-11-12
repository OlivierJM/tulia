import { Button } from '@keelson/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ScanSearch } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api';

/** Bulk "Run discovery" on the selected servers. */
export function BulkDiscoverButton({
  serverIds,
  onDone,
}: {
  serverIds: string[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: () =>
      api<{ started: unknown[]; skipped: { reason: string }[] }>('/servers/discover', {
        body: { serverIds },
      }),
    onSuccess: (r) => {
      toast.success(
        `Discovery started on ${r.started.length} server${r.started.length === 1 ? '' : 's'}`,
        {
          description: r.skipped.length
            ? `${r.skipped.length} skipped: ${r.skipped[0]?.reason}`
            : undefined,
        },
      );
      qc.invalidateQueries({ queryKey: ['runs'] });
      onDone();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={serverIds.length === 0 || run.isPending}
      onClick={() => run.mutate()}
    >
      <ScanSearch aria-hidden="true" />
      Run discovery{serverIds.length ? ` (${serverIds.length})` : ''}
    </Button>
  );
}
