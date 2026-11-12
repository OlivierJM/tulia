import { EmptyState, PageHeader } from '@keelson/ui';
import { Construction } from 'lucide-react';

export function Placeholder({ title, description }: { title: string; description: string }) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <EmptyState
        icon={Construction}
        title="Not built yet"
        description="This page arrives in a later release."
      />
    </>
  );
}
