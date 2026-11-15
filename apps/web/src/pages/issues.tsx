import { useNavigate, useSearch } from '@tanstack/react-router';
import type { Severity } from '@tulia/shared';
import { PageHeader } from '@tulia/ui';
import { FindingsList } from './server-detail';

/** Open issues across the fleet; the overview's severity tiles link here. */
export default function IssuesPage() {
  const search = useSearch({ from: '/app/issues' });
  const navigate = useNavigate({ from: '/issues' });
  return (
    <>
      <PageHeader
        title="Issues"
        description="Open issues on every server and migration, most severe first."
      />
      <FindingsList
        initialSeverity={search.severity as Severity | undefined}
        onSeverityChange={(severity) => navigate({ search: { severity }, replace: true })}
      />
    </>
  );
}
