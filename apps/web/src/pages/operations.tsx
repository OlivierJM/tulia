import { type Tier, tierLabels } from '@keelson/shared';
import {
  Badge,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  EmptyState,
  PageHeader,
  Skeleton,
} from '@keelson/ui';
import { useQuery } from '@tanstack/react-query';
import { BookOpenCheck } from 'lucide-react';
import { useState } from 'react';
import { CodeBlock, CopyButton } from '../components/common';
import { api } from '../lib/api';

interface OperationInfo {
  id: string;
  title: string;
  description: string;
  tier: Tier;
  tierExplanation: string;
  kind: string;
  privilege: string;
  timeoutSeconds: number;
  rollback: string | null;
  allowedPaths: string[];
  inputSchema: {
    properties?: Record<string, { type?: string; default?: unknown; description?: string }>;
  };
  scriptName: string | null;
  scriptSha256: string | null;
  script?: string | null;
}

const tierOrder: Tier[] = ['read', 'additive', 'destructive', 'cutover'];

export default function OperationsPage() {
  const ops = useQuery({
    queryKey: ['operations'],
    queryFn: () => api<{ items: OperationInfo[] }>('/operations'),
  });
  const [selected, setSelected] = useState<string | null>(null);
  const items = ops.data?.items ?? [];
  return (
    <>
      <PageHeader
        title="Operations"
        description="Keelson can only do what is listed here. Each operation has a fixed, versioned script, typed inputs and an approval tier, and every run is audited."
      />
      {ops.isLoading ? (
        <Skeleton className="h-64" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={BookOpenCheck}
          title="No operations"
          description="The catalog is empty."
        />
      ) : (
        <div className="flex flex-col gap-8">
          {tierOrder
            .filter((t) => items.some((o) => o.tier === t))
            .map((tier) => (
              <section key={tier} aria-labelledby={`tier-${tier}`} className="flex flex-col gap-3">
                <h2 id={`tier-${tier}`} className="flex items-center gap-2 text-sm font-semibold">
                  <Badge variant={tier}>{tierLabels[tier]}</Badge>
                  <span className="font-normal text-muted-foreground">
                    {items.find((o) => o.tier === tier)?.tierExplanation}
                  </span>
                </h2>
                <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {items
                    .filter((o) => o.tier === tier)
                    .map((o) => (
                      <li key={o.id}>
                        <button
                          type="button"
                          onClick={() => setSelected(o.id)}
                          className="h-full w-full text-left"
                        >
                          <Card className="h-full hover:border-border-strong">
                            <CardContent className="flex h-full flex-col gap-2 p-4">
                              <span className="font-medium">{o.title}</span>
                              <span className="line-clamp-3 text-sm text-muted-foreground">
                                {o.description}
                              </span>
                              <span className="mt-auto font-mono text-xs text-muted-foreground">
                                {o.id}
                              </span>
                            </CardContent>
                          </Card>
                        </button>
                      </li>
                    ))}
                </ul>
              </section>
            ))}
        </div>
      )}
      <Dialog open={selected !== null} onOpenChange={(o) => !o && setSelected(null)}>
        {selected ? <OperationDetail id={selected} /> : null}
      </Dialog>
    </>
  );
}

function OperationDetail({ id }: { id: string }) {
  const op = useQuery({
    queryKey: ['operation', id],
    queryFn: () => api<OperationInfo>(`/operations/${id}`),
  });
  const o = op.data;
  return (
    <DialogContent
      side="right"
      title={o?.title ?? id}
      description={o?.description}
      className="max-w-2xl"
    >
      {!o ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="flex flex-col gap-5 text-sm">
          <dl className="grid grid-cols-2 gap-3">
            <div>
              <dt className="text-xs text-muted-foreground">Tier</dt>
              <dd>
                <Badge variant={o.tier}>{tierLabels[o.tier]}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Runs as</dt>
              <dd>
                {o.privilege === 'user'
                  ? 'The SSH user'
                  : o.privilege === 'root'
                    ? 'root (sudo)'
                    : 'Allowlisted sudo'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Timeout</dt>
              <dd>{o.timeoutSeconds} s</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Undo</dt>
              <dd>
                {o.rollback ? (
                  <span className="font-mono text-xs">{o.rollback}</span>
                ) : (
                  'Not needed or not possible'
                )}
              </dd>
            </div>
          </dl>
          <div>
            <h3 className="mb-2 text-xs font-medium text-muted-foreground">Inputs</h3>
            {Object.keys(o.inputSchema.properties ?? {}).length === 0 ? (
              <p className="text-muted-foreground">None.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {Object.entries(o.inputSchema.properties ?? {}).map(([k, v]) => (
                  <li key={k}>
                    <span className="font-mono text-xs">{k}</span>{' '}
                    <span className="text-muted-foreground">
                      {v.type ?? ''}
                      {v.default !== undefined ? ` (default ${JSON.stringify(v.default)})` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {o.script ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                  Script <span className="font-mono">{o.scriptName}</span>
                </h3>
                <CopyButton value={o.scriptSha256 ?? ''} label="Copy hash" />
              </div>
              <p className="break-all font-mono text-xs text-muted-foreground">
                sha256 {o.scriptSha256}
              </p>
              <CodeBlock className="max-h-[28rem]">{o.script}</CodeBlock>
            </div>
          ) : (
            <p className="text-muted-foreground">
              This operation calls the {o.kind === 'api' ? 'AWS or GitHub API' : 'Keelson worker'},
              so there is no server script.
            </p>
          )}
        </div>
      )}
    </DialogContent>
  );
}
