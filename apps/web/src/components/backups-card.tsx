import { Link } from '@tanstack/react-router';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  RelativeTime,
  StatusBadge,
} from '@tulia/ui';
import type { MigrationDetail } from '../lib/migrations';

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

/** Backups taken for this migration, with checksums and verification state. */
export function BackupsCard({ backups }: { backups: MigrationDetail['backups'] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Backups</CardTitle>
        <CardDescription>
          Taken on the old server, verified by checksum and a scratch restore before anything is
          restored.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {backups.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            None yet. The Restore stage starts with a backup of the database and files.
          </p>
        ) : (
          <ul className="flex flex-col gap-3 text-sm">
            {backups.map((b) => (
              <li key={b.id} className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {b.kind === 'database' ? 'Database dump' : 'Uploads and storage'}
                  </span>
                  <StatusBadge
                    status={b.verifiedAt ? 'healthy' : 'attention'}
                    label={b.verifiedAt ? 'Verified' : 'Not verified'}
                  />
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatBytes(b.sizeBytes)} on {b.serverName ?? 'the source'} ·{' '}
                  <RelativeTime value={b.createdAt} />
                  {b.runId ? (
                    <>
                      {' · '}
                      <Link to="/runs/$runId" params={{ runId: b.runId }} className="underline">
                        run
                      </Link>
                    </>
                  ) : null}
                </span>
                <span className="break-all font-mono text-xs text-muted-foreground">
                  {b.location}
                  <br />
                  sha256 {b.sha256}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
