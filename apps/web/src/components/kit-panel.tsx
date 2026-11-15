import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  Field,
  Input,
  Skeleton,
} from '@tulia/ui';
import { Download, ExternalLink, GitPullRequest } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api';
import { usePermission } from '../lib/shell-data';
import { CodeBlock, FormError } from './common';

interface KitResponse {
  kit: string;
  version: string;
  repo: string;
  githubConnected: boolean;
  pullRequests: Record<string, { number: number; url: string }>;
  changeSets: {
    id: 'pipeline' | 'php';
    title: string;
    body: string;
    files: { path: string; isNew: boolean }[];
    warnings: string[];
    variables: Record<string, string>;
    patch: string;
  }[];
}

/** The release-pipeline kit for the app repository (Part G.6): review, download a patch, or open a PR. */
export function KitPanel({ migrationId }: { migrationId: string }) {
  const kit = useQuery({
    queryKey: ['kit', migrationId],
    queryFn: () => api<KitResponse>(`/migrations/${migrationId}/kit`),
    retry: false,
  });
  const canWrite = usePermission('migrations.write');
  const [open, setOpen] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  if (kit.isLoading) return <Skeleton className="h-40" />;
  if (!kit.data) return null;
  const k = kit.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Deploy script updates</CardTitle>
        <CardDescription>
          Changes Tulia proposes to <span className="font-mono">{k.repo}</span> ({k.kit} v
          {k.version}). Merge the pipeline changes before the test deploys; they keep working
          against the current server.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {k.changeSets.map((c) => {
          const pr = k.pullRequests[c.id];
          return (
            <div
              key={c.id}
              className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{c.title}</span>
                {pr ? (
                  <a
                    href={pr.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-accent underline"
                  >
                    Pull request #{pr.number}
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
              <ul className="flex flex-wrap gap-1">
                {c.files.map((f) => (
                  <li key={f.path}>
                    <Badge variant={f.isNew ? 'accent' : 'neutral'}>
                      {f.isNew ? 'new ' : ''}
                      {f.path}
                    </Badge>
                  </li>
                ))}
              </ul>
              {Object.keys(c.variables).length ? (
                <p className="text-xs text-muted-foreground">
                  Repository variables seeded with today's values:{' '}
                  {Object.keys(c.variables).join(', ')}.
                </p>
              ) : null}
              {c.warnings.map((w) => (
                <p key={w} className="text-xs text-attention">
                  {w}
                </p>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setPreview(preview === c.id ? null : c.id)}
                  aria-expanded={preview === c.id}
                >
                  {preview === c.id ? 'Hide the diff' : 'Show the diff'}
                </Button>
                <Button size="sm" variant="secondary" asChild>
                  <a href={`/api/v1/migrations/${migrationId}/kit/${c.id}/patch`} download>
                    <Download aria-hidden="true" />
                    Download patch
                  </a>
                </Button>
                {canWrite && k.githubConnected && !pr && c.files.length ? (
                  <Button size="sm" onClick={() => setOpen(c.id)}>
                    <GitPullRequest aria-hidden="true" />
                    Open pull request
                  </Button>
                ) : null}
              </div>
              {preview === c.id ? (
                <CodeBlock className="max-h-80">{c.patch || 'No changes.'}</CodeBlock>
              ) : null}
            </div>
          );
        })}
      </CardContent>
      <Dialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        {open ? (
          <OpenPrDialog
            migrationId={migrationId}
            changeSet={open}
            repo={k.repo}
            onDone={() => setOpen(null)}
          />
        ) : null}
      </Dialog>
    </Card>
  );
}

function OpenPrDialog({
  migrationId,
  changeSet,
  repo,
  onDone,
}: {
  migrationId: string;
  changeSet: string;
  repo: string;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState('');
  const open = useMutation({
    mutationFn: () =>
      api<{ number: number; url: string }>(
        `/migrations/${migrationId}/kit/${changeSet}/pull-request`,
        { body: { confirmRepo: confirm } },
      ),
    onSuccess: (pr) => {
      toast.success(`Opened pull request #${pr.number}`);
      qc.invalidateQueries({ queryKey: ['kit', migrationId] });
      onDone();
    },
  });
  return (
    <DialogContent
      title="Open a pull request"
      description={`Tulia pushes a branch to ${repo}, opens a pull request and adds the repository variables with today's values (merging changes nothing until go-live).`}
    >
      <div className="flex flex-col gap-4">
        <Field label={`Type the repository name to confirm (${repo})`}>
          {(p) => (
            <Input
              {...p}
              autoComplete="off"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          )}
        </Field>
        <FormError message={open.error ? errorMessage(open.error) : null} />
        <div>
          <Button onClick={() => open.mutate()} disabled={open.isPending || confirm !== repo}>
            Open pull request
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}
