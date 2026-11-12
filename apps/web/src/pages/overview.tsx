import { EmptyState, PageHeader } from '@keelson/ui';
import { Server } from 'lucide-react';

export default function OverviewPage() {
  return (
    <>
      <PageHeader title="Overview" description="Fleet health at a glance." />
      <EmptyState
        icon={Server}
        title="No servers yet"
        description="Add a server to see its health, findings and PHP policy status here."
      />
    </>
  );
}
