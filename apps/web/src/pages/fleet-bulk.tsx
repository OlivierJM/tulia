import { Button, Tooltip } from '@keelson/ui';
import { ScanSearch } from 'lucide-react';

/** Bulk "Run discovery". Wired to the discovery operation in Phase 2. */
export function BulkDiscoverButton({ serverIds }: { serverIds: string[]; onDone: () => void }) {
  return (
    <Tooltip content="Discovery arrives with the SSH runner.">
      <span>
        <Button variant="secondary" size="sm" disabled aria-disabled="true">
          <ScanSearch aria-hidden="true" />
          Run discovery{serverIds.length ? ` (${serverIds.length})` : ''}
        </Button>
      </span>
    </Tooltip>
  );
}
