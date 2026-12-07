import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Input } from '@tulia/ui';
import { CircleCheck, CircleX, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api';
import type { MigrationDetail } from '../lib/migrations';
import { usePermission } from '../lib/shell-data';

const kindLabel = { http: 'Page', database: 'Table', files: 'Files', env: '.env key' } as const;

/** The old/new server comparison (issue 7) and, for approvers, accepting its blocking differences. */
export function ServerComparison({ m }: { m: MigrationDetail }) {
  const report = m.serverComparison;
  const canAccept = usePermission('approvals.decide');
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const accept = useMutation({
    mutationFn: () =>
      api<{ ok: boolean }>(`/migrations/${m.id}/comparison/accept`, {
        method: 'POST',
        body: { at: report?.at, note: note.trim() || undefined },
      }),
    onSuccess: () => {
      toast.success('Differences accepted.');
      void qc.invalidateQueries({ queryKey: ['migration', m.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!report) return null;
  const stale = Boolean(m.plan) && report.planVersion !== m.plan?.version;
  const blocking = report.differences.filter((d) => d.blocking);
  const other = report.differences.filter((d) => !d.blocking);
  return (
    <section className="flex flex-col gap-3" aria-label="Server comparison">
      <div className="flex items-start gap-2 text-sm">
        {stale ? (
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-attention" aria-hidden="true" />
        ) : report.blocking === 0 ? (
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-healthy" aria-hidden="true" />
        ) : report.accepted ? (
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-attention" aria-hidden="true" />
        ) : (
          <CircleX className="mt-0.5 size-4 shrink-0 text-blocked" aria-hidden="true" />
        )}
        <div>
          <h3 className="font-medium">
            Server comparison: {report.sourceName} and {report.targetName}
          </h3>
          <p className="text-xs text-muted-foreground">
            {new Date(report.at).toLocaleString()}: {report.checked.paths} pages,{' '}
            {report.checked.tables} tables, {report.checked.envKeys} .env keys (names only).{' '}
            {report.differences.length === 0
              ? 'No differences.'
              : `${report.differences.length} differences, ${report.blocking} blocking go-live.`}
            {report.accepted
              ? ` Accepted by ${report.accepted.name}${report.accepted.note ? `: ${report.accepted.note}` : ''}.`
              : ''}
          </p>
          {stale ? (
            <p className="text-xs font-medium text-attention">
              Out of date: this report is from plan version {report.planVersion ?? 'unknown'}, the
              plan is now version {m.plan?.version}. Run Test deploys again for a current one.
            </p>
          ) : null}
        </div>
      </div>
      {report.differences.length ? (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <caption className="sr-only">Differences between the old and new servers</caption>
            <thead className="bg-muted text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2">
                  What
                </th>
                <th scope="col" className="px-3 py-2">
                  Old server
                </th>
                <th scope="col" className="px-3 py-2">
                  New server
                </th>
                <th scope="col" className="px-3 py-2">
                  Note
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {[...blocking, ...other].map((d) => (
                <tr key={`${d.kind}:${d.item}:${d.note}`}>
                  <td className="px-3 py-2">
                    <span className={d.blocking ? 'text-blocked' : 'text-muted-foreground'}>
                      {d.blocking ? 'Blocking' : 'Info'}
                    </span>{' '}
                    {kindLabel[d.kind]} <code className="break-all">{d.item}</code>
                  </td>
                  <td className="px-3 py-2">{d.source}</td>
                  <td className="px-3 py-2">{d.target}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">{d.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {report.blocking > 0 && !report.accepted && !stale && canAccept ? (
        <form
          className="flex flex-wrap items-end gap-3 rounded-md border border-attention/40 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            accept.mutate();
          }}
        >
          <div className="min-w-64 flex-1">
            <Field label="Why these differences are acceptable">
              {(p) => (
                <Input
                  {...p}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                />
              )}
            </Field>
          </div>
          <Button type="submit" variant="secondary" disabled={accept.isPending}>
            Accept {report.blocking} differences
          </Button>
        </form>
      ) : null}
    </section>
  );
}
