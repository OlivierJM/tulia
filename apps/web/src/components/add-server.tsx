import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Server } from '@tulia/shared';
import { Badge, Button, cn, Field, Input, Skeleton, Textarea } from '@tulia/ui';
import { Check, CircleCheck, KeyRound, Server as ServerIcon, Upload } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage, fieldErrors } from '../lib/api';
import { keys, useSession, useSshKeys } from '../lib/queries';
import { CodeBlock, FormError, Select } from './common';

interface Instance {
  name: string;
  region: string;
  availabilityZone: string;
  blueprintId: string;
  bundleId: string;
  publicIp: string | null;
  staticIpName: string | null;
  username: string;
  registered: boolean;
}

const steps = ['Choose the server', "Confirm it's the right server", 'Add a key and scan'] as const;

function Progress({ step }: { step: number }) {
  return (
    <ol className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Add server progress">
      {steps.map((s, i) => (
        <li
          key={s}
          aria-current={i === step ? 'step' : undefined}
          className={cn(
            'flex items-center gap-1.5',
            i === step ? 'font-medium text-foreground' : 'text-muted-foreground',
          )}
        >
          <span
            className={cn(
              'flex size-5 items-center justify-center rounded-full border text-[11px]',
              i < step
                ? 'border-accent bg-accent text-accent-foreground'
                : i === step
                  ? 'border-accent text-accent'
                  : 'border-border-strong',
            )}
          >
            {i < step ? <Check className="size-3" aria-hidden="true" /> : i + 1}
          </span>
          {s}
        </li>
      ))}
    </ol>
  );
}

/**
 * Add server in three steps (Part D.4 #1): choose instance → confirm host key fingerprint → add key
 * and discover. A report from tulia-discover.sh can be uploaded instead for unreachable servers.
 */
export function AddServerFlow({
  onCreated,
  onDone,
  startAt = 0,
  existing,
}: {
  onCreated?: (server: Server) => void;
  onDone: (result: { server: Server; runId?: string }) => void;
  startAt?: number;
  existing?: Server;
}) {
  const [step, setStep] = useState(startAt);
  const [server, setServer] = useState<Server | null>(existing ?? null);
  return (
    <div className="flex flex-col gap-5">
      <Progress step={step} />
      {step === 0 ? (
        <ChooseStep
          onCreated={(s) => {
            setServer(s);
            onCreated?.(s);
            setStep(1);
          }}
        />
      ) : null}
      {step === 1 && server ? (
        <HostKeyStep server={server} onPinned={() => setStep(2)} onUpload={() => setStep(3)} />
      ) : null}
      {step === 2 && server ? (
        <KeyAndDiscoverStep server={server} onDone={onDone} onUpload={() => setStep(3)} />
      ) : null}
      {step === 3 && server ? (
        <UploadReport server={server} onDone={() => onDone({ server })} />
      ) : null}
    </div>
  );
}

function ChooseStep({ onCreated }: { onCreated: (s: Server) => void }) {
  const qc = useQueryClient();
  const instances = useQuery({
    queryKey: ['lightsail-instances'],
    queryFn: () =>
      api<{ items: Instance[] }>('/integrations/lightsail/instances?region=eu-central-1'),
    retry: false,
  });
  const [manual, setManual] = useState(false);
  const [form, setForm] = useState({
    name: '',
    host: '',
    port: '22',
    sshUser: '',
    instanceName: '',
    region: '',
    availabilityZone: '',
    blueprint: '',
    bundle: '',
    staticIpName: '',
  });
  const create = useMutation({
    mutationFn: () =>
      api<Server>('/servers', {
        body: {
          name: form.name,
          host: form.host,
          port: Number(form.port) || 22,
          ...(form.sshUser ? { sshUser: form.sshUser } : {}),
          ...(form.instanceName
            ? {
                instanceName: form.instanceName,
                region: form.region,
                availabilityZone: form.availabilityZone,
                blueprint: form.blueprint,
                bundle: form.bundle,
                ...(form.staticIpName ? { staticIpName: form.staticIpName } : {}),
              }
            : { provider: 'other' }),
        },
      }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['servers'] });
      onCreated(s);
    },
  });
  const errors = fieldErrors(create.error);
  const pick = (i: Instance) =>
    setForm({
      name: i.name.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
      host: i.publicIp ?? '',
      port: '22',
      sshUser: i.username,
      instanceName: i.name,
      region: i.region,
      availabilityZone: i.availabilityZone,
      blueprint: i.blueprintId,
      bundle: i.bundleId,
      staticIpName: i.staticIpName ?? '',
    });
  const showList = !manual && !instances.isError;
  return (
    <div className="flex flex-col gap-5">
      {showList ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Choose a Lightsail instance</legend>
          {instances.isLoading ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {(instances.data?.items ?? []).map((i) => {
                const selected = form.instanceName === i.name;
                return (
                  <li key={i.name}>
                    <button
                      type="button"
                      disabled={i.registered}
                      aria-pressed={selected}
                      onClick={() => pick(i)}
                      className="flex w-full items-center gap-3 rounded-md border border-border px-3 py-2.5 text-left text-sm hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-60 aria-pressed:border-accent aria-pressed:bg-accent-soft"
                    >
                      <ServerIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="font-medium">{i.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {i.publicIp ?? 'no public IP'} · {i.availabilityZone} · {i.blueprintId}
                        </span>
                      </span>
                      {i.registered ? (
                        <Badge>Already added</Badge>
                      ) : selected ? (
                        <CircleCheck className="size-4 text-accent" aria-label="Selected" />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <Button variant="link" className="self-start" onClick={() => setManual(true)}>
            Enter a host and port instead
          </Button>
        </fieldset>
      ) : (
        <div className="flex flex-col gap-4">
          {instances.isError ? (
            <p className="text-sm text-muted-foreground">
              AWS is not connected, so enter the server's address. You can connect AWS later in
              Settings.
            </p>
          ) : (
            <Button variant="link" className="self-start" onClick={() => setManual(false)}>
              Choose from Lightsail instead
            </Button>
          )}
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
            <Field label="Host or IP address" error={errors.host}>
              {(p) => (
                <Input
                  {...p}
                  value={form.host}
                  onChange={(e) =>
                    setForm({ ...form, host: e.target.value.trim(), instanceName: '' })
                  }
                />
              )}
            </Field>
            <Field label="SSH port" error={errors.port}>
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={form.port}
                  onChange={(e) => setForm({ ...form, port: e.target.value })}
                />
              )}
            </Field>
          </div>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Name in Tulia"
          hint="Lowercase letters, numbers and dashes."
          error={errors.name}
        >
          {(p) => (
            <Input
              {...p}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="SSH user"
          hint="For example ubuntu, bitnami or deploy."
          error={errors.sshUser}
        >
          {(p) => (
            <Input
              {...p}
              value={form.sshUser}
              onChange={(e) => setForm({ ...form, sshUser: e.target.value.trim() })}
            />
          )}
        </Field>
      </div>
      <FormError
        message={
          create.error && Object.keys(errors).length === 0 ? errorMessage(create.error) : null
        }
      />
      <div>
        <Button
          onClick={() => create.mutate()}
          disabled={create.isPending || !form.name || !form.host}
        >
          {create.isPending ? 'Adding…' : 'Continue'}
        </Button>
      </div>
    </div>
  );
}

function HostKeyStep({
  server,
  onPinned,
  onUpload,
}: {
  server: Server;
  onPinned: () => void;
  onUpload: () => void;
}) {
  const qc = useQueryClient();
  const role = useSession().data?.role;
  const canAllow = role === 'owner' || role === 'admin';
  const [allow, setAllow] = useState(true);
  const scan = useQuery({
    queryKey: ['host-key-scan', server.id],
    queryFn: () =>
      api<{ fingerprint: string; keyType: string; knownHostsLine: string | null }>(
        `/servers/${server.id}/host-key/scan`,
        { method: 'POST' },
      ),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const pin = useMutation({
    mutationFn: async () => {
      await api(`/servers/${server.id}/host-key/pin`, {
        body: { fingerprint: scan.data!.fingerprint },
      });
      if (allow && canAllow) await api(`/servers/${server.id}/allow-remote`, { method: 'POST' });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.server(server.id) });
      onPinned();
    },
  });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        Tulia connected to{' '}
        <span className="font-mono">
          {server.host}:{server.port}
        </span>{' '}
        and read its host key, the server's unique SSH identity. To confirm it is the right server,
        compare the fingerprint below with the one in the Lightsail console (or run{' '}
        <code className="font-mono">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code> on the
        server). From then on Tulia refuses to connect if the identity changes.
      </p>
      {scan.isLoading ? (
        <Skeleton className="h-16" />
      ) : scan.isError ? (
        <div className="flex flex-col gap-2">
          <FormError message={`${errorMessage(scan.error)} The server was not changed.`} />
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => scan.refetch()}>
              Try again
            </Button>
            <Button variant="ghost" onClick={onUpload}>
              <Upload aria-hidden="true" />
              Upload a scan report instead
            </Button>
          </div>
        </div>
      ) : scan.data ? (
        <>
          <div className="rounded-md border border-border p-4">
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <KeyRound className="size-4" aria-hidden="true" />
              {scan.data.keyType} host key fingerprint
            </p>
            <p className="mt-1 break-all font-mono text-base">{scan.data.fingerprint}</p>
          </div>
          {canAllow ? (
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--accent)]"
                checked={allow}
                onChange={(e) => setAllow(e.target.checked)}
              />
              <span>
                Allow Tulia to run operations on <span className="font-mono">{server.host}</span>
                <span className="block text-muted-foreground">
                  Adds it to the workspace's allowed servers. Real servers also need
                  TULIA_ALLOW_REMOTE=1.
                </span>
              </span>
            </label>
          ) : null}
          <FormError message={pin.error ? errorMessage(pin.error) : null} />
          <div className="flex gap-2">
            <Button onClick={() => pin.mutate()} disabled={pin.isPending}>
              It matches, confirm this server
            </Button>
            <Button variant="ghost" onClick={() => scan.refetch()}>
              Scan again
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function KeyAndDiscoverStep({
  server,
  onDone,
  onUpload,
}: {
  server: Server;
  onDone: (r: { server: Server; runId?: string }) => void;
  onUpload: () => void;
}) {
  const qc = useQueryClient();
  const sshKeys = useSshKeys();
  const [keyId, setKeyId] = useState(server.sshKeyId ?? '');
  const [newKey, setNewKey] = useState({ name: '', privateKey: '' });
  const items = sshKeys.data?.items ?? [];
  const useNew = items.length === 0 || keyId === 'new';
  const go = useMutation({
    mutationFn: async () => {
      let id = keyId;
      if (useNew) id = (await api<{ id: string }>('/ssh-keys', { body: newKey })).id;
      await api(`/servers/${server.id}`, { method: 'PATCH', body: { sshKeyId: id } });
      return api<{ runId: string }>(`/servers/${server.id}/discover`, { body: {} });
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: keys.sshKeys });
      qc.invalidateQueries({ queryKey: ['servers'] });
      onDone({ server, runId: r.runId });
    },
  });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        Choose the private key Tulia should use. It is stored encrypted and only used by catalog
        operations. A scan only reads the server.
      </p>
      {items.length > 0 ? (
        <Field label="SSH key">
          {(p) => (
            <Select {...p} value={keyId} onChange={(e) => setKeyId(e.target.value)}>
              <option value="">Choose a key…</option>
              {items.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name} ({k.fingerprint.slice(0, 20)}…)
                </option>
              ))}
              <option value="new">Add a new key…</option>
            </Select>
          )}
        </Field>
      ) : null}
      {useNew ? (
        <>
          <Field label="Key name">
            {(p) => (
              <Input
                {...p}
                placeholder="lightsail-default-eu-central-1"
                value={newKey.name}
                onChange={(e) => setNewKey({ ...newKey, name: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Private key"
            hint="Unencrypted OpenSSH key (ed25519 or RSA). Encrypted before it is stored."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={6}
                spellCheck={false}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                value={newKey.privateKey}
                onChange={(e) => setNewKey({ ...newKey, privateKey: e.target.value })}
              />
            )}
          </Field>
        </>
      ) : null}
      <FormError message={go.error ? errorMessage(go.error) : null} />
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => go.mutate()}
          disabled={
            go.isPending || (useNew ? !newKey.name || newKey.privateKey.length < 64 : !keyId)
          }
        >
          {go.isPending ? 'Starting…' : 'Save key and run a scan'}
        </Button>
        <Button variant="ghost" onClick={onUpload}>
          Upload a report instead
        </Button>
      </div>
    </div>
  );
}

export function UploadReport({ server, onDone }: { server: Server; onDone: () => void }) {
  const qc = useQueryClient();
  const [report, setReport] = useState('');
  const upload = useMutation({
    mutationFn: () =>
      api<{ findings: number }>(`/servers/${server.id}/discovery/upload`, { body: { report } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['servers'] });
      qc.invalidateQueries({ queryKey: keys.server(server.id) });
      onDone();
    },
  });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        For servers Tulia cannot reach yet: run the read-only scan script on the server, then upload
        the report it writes.
      </p>
      <CodeBlock>{`sudo bash tulia-discover.sh /opt/bitnami/nginx/html php\n# then copy the /tmp/tulia-discovery-*.txt file it prints`}</CodeBlock>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Report file
        <input
          type="file"
          accept=".txt,text/plain"
          className="text-sm font-normal"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) setReport(await f.text());
          }}
        />
      </label>
      <Field label="Or paste the report">
        {(p) => (
          <Textarea {...p} rows={6} value={report} onChange={(e) => setReport(e.target.value)} />
        )}
      </Field>
      <FormError message={upload.error ? errorMessage(upload.error) : null} />
      <div>
        <Button onClick={() => upload.mutate()} disabled={upload.isPending || report.length < 100}>
          {upload.isPending ? 'Reading…' : 'Upload report'}
        </Button>
      </div>
    </div>
  );
}
