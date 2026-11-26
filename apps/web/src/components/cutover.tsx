import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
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
} from '@tulia/ui';
import { CircleCheck, CircleX, TriangleAlert, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api';
import type { MigrationDetail } from '../lib/migrations';
import { usePermission } from '../lib/shell-data';
import { FormError } from './common';

const ACTIVE = ['queued', 'running', 'waiting_approval'];

/** Go-live has started on this plan version and the owner has not signed off. */
export function rollbackAvailable(m: MigrationDetail): boolean {
  return Boolean(m.stageRuns.cutover) && !m.signedOffAt;
}

/** True when the most recent of cutover/rollback is a finished rollback. */
export function rolledBack(m: MigrationDetail): boolean {
  const c = m.stageRuns.cutover;
  const r = m.stageRuns.rollback;
  return Boolean(c && r && r.createdAt > c.createdAt && r.state === 'succeeded');
}

/** The readiness checklist (G.9): every required item green before Go live is enabled. */
export function PreflightList({ items }: { items: MigrationDetail['preflight'] }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Readiness checklist</h3>
      <ul className="flex flex-col gap-2" aria-label="Readiness checklist">
        {items.map((i) => (
          <li key={i.key} className="flex items-start gap-2 text-sm">
            {i.ok ? (
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-healthy" aria-hidden="true" />
            ) : i.optional ? (
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-attention" aria-hidden="true" />
            ) : (
              <CircleX className="mt-0.5 size-4 shrink-0 text-blocked" aria-hidden="true" />
            )}
            <span>
              <span className="font-medium">{i.label}</span>
              {i.optional ? (
                <span className="ml-1.5 text-xs text-muted-foreground">(optional)</span>
              ) : null}
              <span className="sr-only">
                {i.ok ? ' (ready)' : i.optional ? ' (not set up, optional)' : ' (not ready)'}
              </span>
              <span className="block text-xs text-muted-foreground">{i.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TypedConfirm({
  title,
  description,
  expected,
  label,
  action,
  danger,
  onConfirm,
  pending,
  error,
}: {
  title: string;
  description: string;
  expected: string;
  label: string;
  action: string;
  danger?: boolean;
  onConfirm: () => void;
  pending: boolean;
  error: unknown;
}) {
  const [value, setValue] = useState('');
  return (
    <DialogContent title={title} description={description}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (value === expected) onConfirm();
        }}
      >
        <Field label={`${label} (${expected})`}>
          {(p) => (
            <Input
              {...p}
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </Field>
        <FormError message={error ? errorMessage(error) : null} />
        <div>
          <Button
            type="submit"
            variant={danger ? 'danger' : 'primary'}
            disabled={pending || value !== expected}
          >
            {action}
          </Button>
        </div>
      </form>
    </DialogContent>
  );
}

/** "Go live": countdown-free, with the new server's name typed (D.4 #5). */
export function StartCutover({
  migration: m,
  disabled,
}: {
  migration: MigrationDetail;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const start = useMutation({
    mutationFn: (confirm: string) =>
      api<{ runId: string }>(`/migrations/${m.id}/stages/cutover/run`, { body: { confirm } }),
    onSuccess: (r) => {
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['migration', m.id] });
      navigate({ to: '/runs/$runId', params: { runId: r.runId } });
    },
  });
  const target = m.target?.name ?? '';
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button onClick={() => setOpen(true)} disabled={disabled}>
        {m.stageRuns.cutover ? 'Go live again' : 'Go live'}
      </Button>
      {open ? (
        <TypedConfirm
          title="Go live"
          description={`Puts ${m.source?.name ?? 'the old server'} in maintenance, copies the final data, moves the static IP to ${target} and points deploys at it. Roll back stays available until the migration is finished.`}
          expected={target}
          label="Type the new server's name"
          action="Go live now"
          onConfirm={() => start.mutate(target)}
          pending={start.isPending}
          error={start.error}
        />
      ) : null}
    </Dialog>
  );
}

/** The large, always-visible Roll back control from go-live start until sign-off (D.4 #5). */
export function RollbackBar({ migration: m }: { migration: MigrationDetail }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canRun = usePermission('operations.run');
  const rollback = useMutation({
    mutationFn: (confirm: string) =>
      api<{ runId: string }>(`/migrations/${m.id}/rollback`, { body: { confirm } }),
    onSuccess: (r) => {
      setOpen(false);
      toast.success('Rollback started');
      qc.invalidateQueries({ queryKey: ['migration', m.id] });
      navigate({ to: '/runs/$runId', params: { runId: r.runId } });
    },
  });
  if (!rollbackAvailable(m)) return null;
  const source = m.source?.name ?? '';
  const rb = m.stageRuns.rollback;
  const cut = m.stageRuns.cutover!;
  const rollbackRunning = rb && ACTIVE.includes(rb.state) && rb.createdAt > cut.createdAt;
  const back = rolledBack(m);
  const steps = m.plan?.steps.filter((s) => s.stage === 'rollback') ?? [];
  const approved = m.preflight.find((i) => i.key === 'rollback_approved')?.ok;
  return (
    <section
      aria-label="Roll back"
      className="sticky top-2 z-20 mb-6 flex flex-wrap items-center justify-between gap-4 rounded-lg border-2 border-blocked/60 bg-surface-raised p-4 shadow-sm"
    >
      <div className="flex max-w-2xl flex-col gap-1 text-sm">
        <span className="font-semibold">
          {back
            ? `Rolled back to ${source}`
            : rollbackRunning
              ? 'Rolling back…'
              : ACTIVE.includes(cut.state)
                ? 'Going live'
                : cut.state === 'succeeded'
                  ? `Live on ${m.target?.name ?? 'the new server'}`
                  : `Go-live ${cut.state.replace('_', ' ')}`}
        </span>
        <span className="text-muted-foreground">
          {back
            ? 'Traffic, the scheduler and deploys are on the old server again. Go live again once the cause is fixed.'
            : `Roll back moves the static IP, the scheduler and deploys back to ${source}. It stays here until the migration is finished.`}
        </span>
        {m.rollbackWrites?.newWrites ? (
          <span className="flex items-start gap-1.5 text-attention" role="alert">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            The new server received writes after go-live (
            {m.rollbackWrites.changedTables.join(', ')}). Reconcile this data before declaring the
            rollback done.
          </span>
        ) : null}
      </div>
      {rollbackRunning && rb ? (
        <Button asChild variant="secondary" size="lg">
          <Link to="/runs/$runId" params={{ runId: rb.runId }}>
            Open the rollback
          </Link>
        </Button>
      ) : back || !canRun ? null : (
        <Dialog open={open} onOpenChange={setOpen}>
          <Button variant="danger" size="lg" onClick={() => setOpen(true)}>
            <Undo2 aria-hidden="true" />
            Roll back
          </Button>
          {open ? (
            <TypedConfirm
              title={`Roll back to ${source}`}
              description={`${steps.length} steps: ${steps.map((s) => s.title.toLowerCase()).join(', ')}. ${approved ? 'The rollback is approved.' : 'It will wait for its approval.'}${ACTIVE.includes(cut.state) ? ' The running go-live is stopped first.' : ''}`}
              expected={source}
              label="Type the old server's name"
              action="Roll back now"
              danger
              onConfirm={() => rollback.mutate(source)}
              pending={rollback.isPending}
              error={rollback.error}
            />
          ) : null}
        </Dialog>
      )}
    </section>
  );
}

/** The owner's sign-off after monitoring (G.9 step 11). */
export function SignOffCard({ migration: m }: { migration: MigrationDetail }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const canWrite = usePermission('migrations.write');
  const sign = useMutation({
    mutationFn: (confirm: string) => api(`/migrations/${m.id}/sign-off`, { body: { confirm } }),
    onSuccess: () => {
      setOpen(false);
      toast.success('Migration finished');
      qc.invalidateQueries({ queryKey: ['migration', m.id] });
    },
  });
  const after = [
    `Snapshot ${m.source?.name ?? 'the old server'}, then stop it.`,
    'Delete the .env.save* and .env\\ copies left on the old server.',
    'Remove the Lightsail default key from the CI secrets.',
    'Disable telnet/inetd on any server still running it.',
  ];
  if (m.signedOffAt)
    return (
      <Card>
        <CardHeader>
          <CardTitle>Migration finished</CardTitle>
          <CardDescription>Roll back is no longer offered. Finish these by hand:</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="list-disc pl-5 text-sm">
            {after.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </CardContent>
      </Card>
    );
  const monitored = m.stageRuns.monitor?.state === 'succeeded';
  return (
    <Card className="border-accent/50">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div className="flex max-w-2xl flex-col gap-1">
          <CardTitle>Finish migration</CardTitle>
          <CardDescription>
            When the owner is happy with the agreed monitoring window, finish the migration (the
            owner's sign-off). The old server stays stopped-but-intact until then; afterwards Roll
            back is no longer offered.
          </CardDescription>
        </div>
        {canWrite ? (
          <Dialog open={open} onOpenChange={setOpen}>
            <Button onClick={() => setOpen(true)} disabled={!monitored}>
              Finish migration
            </Button>
            {open ? (
              <TypedConfirm
                title="Finish this migration"
                description="Ends the migration. Roll back is no longer offered."
                expected={m.name}
                label="Type the migration name"
                action="Finish migration"
                onConfirm={() => sign.mutate(m.name)}
                pending={sign.isPending}
                error={sign.error}
              />
            ) : null}
          </Dialog>
        ) : null}
      </CardHeader>
      <CardContent className="text-sm">
        <p className="mb-2 text-muted-foreground">Afterwards, by hand:</p>
        <ul className="list-disc pl-5">
          {after.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
