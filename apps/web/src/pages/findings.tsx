import type { Severity } from '@keelson/shared';
import { PageHeader } from '@keelson/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { FindingsList } from './server-detail';

/** Open findings across the fleet; the overview's severity tiles link here. */
export default function FindingsPage() {
  const search = useSearch({ from: '/app/findings' });
  const navigate = useNavigate({ from: '/findings' });
  return (
    <>
      <PageHeader
        title="Findings"
        description="Open findings on every server and migration, most severe first."
      />
      <FindingsList
        initialSeverity={search.severity as Severity | undefined}
        onSeverityChange={(severity) => navigate({ search: { severity }, replace: true })}
      />
    </>
  );
}
