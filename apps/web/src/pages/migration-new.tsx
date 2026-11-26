import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { Server } from '@tulia/shared';
import {
  Badge,
  Button,
  Card,
  CardContent,
  cn,
  Field,
  Input,
  PageHeader,
  RelativeTime,
  Skeleton,
} from '@tulia/ui';
import { Check, ChevronLeft, CircleCheck, Server as ServerIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { FormError, PolicyBadge, Select } from '../components/common';
import { PlanReview } from '../components/plan';
import { api, errorMessage } from '../lib/api';
import { type MigrationDetail, useMigration } from '../lib/migrations';
import { useServers } from '../lib/queries';

const steps = [
  'Old server',
  'New server',
  'Deploy scripts',
  'Review plan',
  'Request approval',
] as const;

interface Profile {
  id: string;
  name: string;
  version: number;
  spec: {
    instance: { bundle: string; region: string; blueprint: string; domain: string };
    runtime: { phpVersion: string };
  };
}
interface Bundle {
  bundleId: string;
  ramGb: number;
  cpuCount: number;
  diskGb: number;
  priceUsdMonthly: number;
}

function Progress({ step }: { step: number }) {
  return (
    <ol className="mb-6 flex flex-wrap gap-x-5 gap-y-2" aria-label="New migration progress">
      {steps.map((s, i) => (
        <li
          key={s}
          aria-current={i === step ? 'step' : undefined}
          className={cn(
            'flex items-center gap-2 text-sm',
            i === step ? 'font-medium' : 'text-muted-foreground',
          )}
        >
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-full border text-xs',
              i < step
                ? 'border-accent bg-accent text-accent-foreground'
                : i === step
                  ? 'border-accent text-accent'
                  : 'border-border-strong',
            )}
          >
            {i < step ? <Check className="size-3.5" aria-hidden="true" /> : i + 1}
          </span>
          {s}
        </li>
      ))}
    </ol>
  );
}

function ServerChoice({
  servers,
  value,
  onChange,
  disabledId,
  requireDiscovery,
}: {
  servers: Server[];
  value: string;
  onChange: (id: string) => void;
  disabledId?: string;
  requireDiscovery?: boolean;
}) {
  return (
    <ul className="flex flex-col gap-2">
      {servers.map((s) => {
        const disabled = s.id === disabledId || (requireDiscovery && !s.lastDiscoveryAt);
        return (
          <li key={s.id}>
            <button
              type="button"
              disabled={disabled}
              aria-pressed={value === s.id}
              onClick={() => onChange(s.id)}
              className="flex w-full items-center gap-3 rounded-md border border-border px-3 py-2.5 text-left text-sm hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-60 aria-pressed:border-accent aria-pressed:bg-accent-soft"
            >
              <ServerIcon className="size-4 text-muted-foreground" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{s.name}</span>
                <span className="text-xs text-muted-foreground">
                  {s.publicIp ?? s.host} · PHP {s.phpVersion ?? 'unknown'} · scanned{' '}
                  <RelativeTime value={s.lastDiscoveryAt} />
                </span>
              </span>
              <PolicyBadge policy={s.policyStatus} />
              {value === s.id ? (
                <CircleCheck className="size-4 text-accent" aria-label="Selected" />
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default function NewMigrationPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const servers = useServers().data?.items ?? [];
  const profiles = useQuery({
    queryKey: ['profiles'],
    queryFn: () => api<{ items: Profile[] }>('/profiles'),
  });
  const bundles = useQuery({
    queryKey: ['bundles'],
    queryFn: () => api<{ items: Bundle[] }>('/integrations/lightsail/bundles'),
    retry: false,
  });
  const [step, setStep] = useState(0);
  const [sourceId, setSourceId] = useState('');
  const [targetMode, setTargetMode] = useState<'create' | 'existing'>('create');
  const [targetId, setTargetId] = useState('');
  const [targetName, setTargetName] = useState('');
  const [profileId, setProfileId] = useState('');
  const [migrationId, setMigrationId] = useState<string | null>(null);
  const migration = useMigration(migrationId ?? undefined);
  const [error, setError] = useState<string | null>(null);

  const source = servers.find((s) => s.id === sourceId);
  const profile = profiles.data?.items.find((p) => p.id === profileId);
  const bundle = bundles.data?.items.find((b) => b.bundleId === profile?.spec.instance.bundle);
  const targetLabel =
    targetMode === 'existing' ? servers.find((s) => s.id === targetId)?.name : targetName;

  // The draft is saved on the server from the New server step on, so it survives a reload.
  const saveDraft = useMutation({
    mutationFn: async () => {
      const body = {
        name: `Move ${source?.name} to ${targetLabel}`,
        ...(targetMode === 'existing' ? { targetServerId: targetId } : { targetName }),
        profileId,
      };
      if (migrationId) {
        await api(`/migrations/${migrationId}`, {
          method: 'PATCH',
          body: {
            name: body.name,
            profileId,
            ...(targetMode === 'existing'
              ? { targetServerId: targetId }
              : { targetServerId: null, targetName }),
          },
        });
        return migrationId;
      }
      return (
        await api<{ id: string }>('/migrations', { body: { ...body, sourceServerId: sourceId } })
      ).id;
    },
    onSuccess: (id) => {
      setMigrationId(id);
      qc.invalidateQueries({ queryKey: ['migrations'] });
    },
  });
  const generate = useMutation({
    mutationFn: () => api(`/migrations/${migrationId}/plans`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['migration', migrationId] }),
  });
  const request = useMutation({
    mutationFn: (planId: string) =>
      api<{ created: number }>(`/plans/${planId}/request-approvals`, { method: 'POST' }),
    onSuccess: (r) => {
      toast.success(`Requested ${r.created} approval${r.created === 1 ? '' : 's'}`);
      navigate({ to: '/migrations/$migrationId', params: { migrationId: migrationId! } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const next = async () => {
    setError(null);
    try {
      if (step === 1) await saveDraft.mutateAsync();
      if (step === 2 && !migration.data?.plan) await generate.mutateAsync();
      setStep((s) => s + 1);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const canNext =
    (step === 0 && Boolean(sourceId)) ||
    (step === 1 &&
      Boolean(profileId) &&
      (targetMode === 'existing'
        ? Boolean(targetId)
        : /^[a-z0-9][a-z0-9-]{1,62}$/.test(targetName))) ||
    step === 2 ||
    (step === 3 && Boolean(migration.data?.plan));

  return (
    <>
      <Link
        to="/migrations"
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Migrations
      </Link>
      <PageHeader
        title="New migration"
        description="Nothing changes on any server until the plan is approved."
      />
      <Progress step={step} />
      <Card className="max-w-4xl">
        <CardContent className="flex flex-col gap-5 p-6">
          {step === 0 ? (
            <>
              <h2 className="text-base font-semibold">Which server is the app on today?</h2>
              <p className="text-sm text-muted-foreground">
                The plan is built from its latest scan. Servers without one cannot be chosen yet.
              </p>
              <ServerChoice
                servers={servers}
                value={sourceId}
                onChange={setSourceId}
                requireDiscovery
              />
            </>
          ) : null}
          {step === 1 ? (
            <>
              <h2 className="text-base font-semibold">Where should it run?</h2>
              <fieldset className="flex flex-wrap gap-2">
                <legend className="sr-only">New server</legend>
                <Button
                  variant={targetMode === 'create' ? 'secondary' : 'ghost'}
                  aria-pressed={targetMode === 'create'}
                  onClick={() => setTargetMode('create')}
                >
                  Create a new server
                </Button>
                <Button
                  variant={targetMode === 'existing' ? 'secondary' : 'ghost'}
                  aria-pressed={targetMode === 'existing'}
                  onClick={() => setTargetMode('existing')}
                >
                  Use an existing server
                </Button>
              </fieldset>
              {targetMode === 'create' ? (
                <Field
                  label="New server name"
                  hint="Lowercase letters, numbers and dashes. Tulia creates it in Lightsail while it sets up the new server."
                >
                  {(p) => (
                    <Input
                      {...p}
                      value={targetName}
                      onChange={(e) => setTargetName(e.target.value)}
                      placeholder="sekela-staging"
                    />
                  )}
                </Field>
              ) : (
                <ServerChoice
                  servers={servers}
                  value={targetId}
                  onChange={setTargetId}
                  disabledId={sourceId}
                />
              )}
              <Field
                label="Server profile"
                hint="How the new server is built: PHP, Nginx, database, users and limits."
              >
                {(p) => (
                  <Select {...p} value={profileId} onChange={(e) => setProfileId(e.target.value)}>
                    <option value="">Choose a profile…</option>
                    {(profiles.data?.items ?? []).map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.name} (v{pr.version}, PHP {pr.spec.runtime.phpVersion})
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {profile && targetMode === 'create' ? (
                <p className="rounded-md bg-muted p-3 text-sm">
                  {profile.spec.instance.blueprint} in {profile.spec.instance.region}, bundle{' '}
                  {profile.spec.instance.bundle}
                  {bundle ? (
                    <>
                      {' '}
                      ({bundle.ramGb} GB RAM, {bundle.cpuCount} vCPU, {bundle.diskGb} GB SSD).
                      Estimated cost: <strong>${bundle.priceUsdMonthly} per month</strong>; the
                      static IP is free while attached.
                    </>
                  ) : (
                    '. Connect AWS to see the monthly price.'
                  )}
                </p>
              ) : null}
            </>
          ) : null}
          {step === 2 ? (
            <>
              <h2 className="text-base font-semibold">
                Deploy script updates (Laravel release pipeline)
              </h2>
              <p className="text-sm">
                Keeps the app's release layout (releases/N, current, shared .env and storage) and
                its GitHub Actions deploy working. Tulia proposes these changes to the app
                repository, as a pull request you approve:
              </p>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                <li>
                  flush-opcache.sh reloads PHP-FPM through the sudo allowlist before falling back to
                  HTTP.
                </li>
                <li>deploy.sh only copies uploads when a previous release has them.</li>
                <li>
                  CI moves to PHP 8.3 and config.platform.php follows, merged only when the new
                  server is ready.
                </li>
                <li>
                  A deploy-rehearsal.yml workflow deploys to the new server without touching
                  production.
                </li>
                <li>
                  Server values move to repository variables, so go-live is a variable change, not a
                  commit.
                </li>
              </ul>
              <Badge variant="accent" className="self-start">
                laravel-release v1
              </Badge>
            </>
          ) : null}
          {step === 3 ? (
            <ReviewStep
              migration={migration.data}
              loading={migration.isLoading || generate.isPending}
            />
          ) : null}
          {step === 4 && migration.data?.plan ? (
            <>
              <h2 className="text-base font-semibold">Request approval</h2>
              <p className="text-sm">
                Plan version {migration.data.plan.version} needs{' '}
                {migration.data.plan.approvalsNeeded.planWide
                  ? 'one approval for its reversible steps'
                  : 'no plan approval'}
                {migration.data.plan.approvalsNeeded.individual
                  ? ` and ${migration.data.plan.approvalsNeeded.individual} individual approvals for go-live and data-replacing steps, each with the server name typed`
                  : ''}
                . Approvers are notified; approvals expire after the workspace's set time.
              </p>
              {migration.data.blockingFindings.length ? (
                <FormError
                  message={`${migration.data.blockingFindings.length} blocking finding(s) must be resolved before the plan can be approved: ${migration.data.blockingFindings.map((f) => f.title).join('; ')}.`}
                />
              ) : null}
              <div>
                <Button
                  onClick={() => request.mutate(migration.data!.plan!.id)}
                  disabled={request.isPending}
                >
                  Request approvals
                </Button>
              </div>
            </>
          ) : null}
          <FormError message={error} />
          <div className="flex items-center justify-between border-t border-border pt-4">
            {step > 0 ? (
              <Button variant="ghost" onClick={() => setStep((s) => s - 1)}>
                Back
              </Button>
            ) : (
              <Button variant="ghost" asChild>
                <Link to="/migrations">Cancel</Link>
              </Button>
            )}
            <span className="text-xs text-muted-foreground">
              {migrationId ? 'Draft saved' : 'Not saved yet'}
            </span>
            {step < 4 ? (
              <Button
                onClick={next}
                disabled={!canNext || saveDraft.isPending || generate.isPending}
              >
                {step === 2 ? 'Generate plan' : 'Next'}
              </Button>
            ) : (
              <span />
            )}
          </div>
        </CardContent>
      </Card>
    </>
  );
}

function ReviewStep({
  migration,
  loading,
}: {
  migration: MigrationDetail | undefined;
  loading: boolean;
}) {
  if (loading || !migration?.plan) return <Skeleton className="h-96" />;
  const r = migration.plan.reasons;
  return (
    <>
      <h2 className="text-base font-semibold">Review plan version {migration.plan.version}</h2>
      <div className="rounded-md border border-accent/40 bg-accent-soft p-4 text-sm text-accent-soft-foreground">
        <p className="font-medium">New server PHP {r.targetPhp ?? 'not possible'}</p>
        <ul className="mt-1 list-disc pl-5">
          {(r.phpReasons ?? []).map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      </div>
      <PlanReview
        steps={migration.plan.steps}
        names={{
          source: migration.source?.name ?? 'source',
          target: migration.targetName ?? 'target',
        }}
      />
    </>
  );
}
