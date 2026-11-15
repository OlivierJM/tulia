import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  RelativeTime,
  StatusBadge,
} from '@tulia/ui';
import { CircleCheck, CircleX, ExternalLink } from 'lucide-react';
import type { MigrationDetail } from '../lib/migrations';

const REQUIRED = 2;

/** Test deploys (Part D.4 #4): GitHub run status, verification checklist, and the go-live unlock. */
export function RehearsalPanel({ migration: m }: { migration: MigrationDetail }) {
  const version = m.plan?.version;
  const items = m.rehearsals
    .filter((r) => r.planVersion === version)
    .slice()
    .reverse();
  const passed = items.filter((r) => r.status === 'passed').length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Test deploys</CardTitle>
        <CardDescription>
          Real CI deploys to the new server. {Math.min(passed, REQUIRED)} of {REQUIRED} passed on
          plan version {version ?? '–'}
          {passed >= REQUIRED ? ': go-live is unlocked.' : '. Go-live unlocks after two.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label="Test deploys passed"
          aria-valuenow={Math.min(passed, REQUIRED)}
          aria-valuemin={0}
          aria-valuemax={REQUIRED}
        >
          <div
            className="h-full rounded-full bg-healthy"
            style={{ width: `${(Math.min(passed, REQUIRED) / REQUIRED) * 100}%` }}
          />
        </div>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No test deploy yet. Start the Test deploys stage once the kit's pipeline changes are
            merged.
          </p>
        ) : (
          <ol className="flex flex-col gap-3">
            {items.map((r, i) => (
              <li
                key={r.id}
                className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">Test deploy {i + 1}</span>
                  <span className="flex items-center gap-2">
                    {r.githubRunUrl ? (
                      <a
                        href={r.githubRunUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-accent underline"
                      >
                        GitHub run
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </a>
                    ) : null}
                    <StatusBadge
                      status={
                        r.status === 'passed'
                          ? 'healthy'
                          : r.status === 'failed'
                            ? 'blocked'
                            : 'running'
                      }
                      label={
                        r.status === 'passed'
                          ? 'Passed'
                          : r.status === 'failed'
                            ? 'Failed'
                            : 'Deploying'
                      }
                    />
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">
                  <RelativeTime value={r.createdAt} />
                </span>
                {r.checks.length ? (
                  <ul className="grid gap-1 sm:grid-cols-2">
                    {r.checks.map((c) => (
                      <li key={c.name} className="flex items-center gap-1.5 text-xs">
                        {c.passed ? (
                          <CircleCheck className="size-3.5 text-healthy" aria-hidden="true" />
                        ) : (
                          <CircleX className="size-3.5 text-blocked" aria-hidden="true" />
                        )}
                        <span>
                          {c.name}
                          <span className="sr-only">{c.passed ? ' (passed)' : ' (failed)'}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
