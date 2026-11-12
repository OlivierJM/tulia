import type { Server } from '@keelson/shared';
import { Badge, Button, Field, Input, Skeleton } from '@keelson/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Server as ServerIcon } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage, fieldErrors } from '../lib/api';
import { keys } from '../lib/queries';
import { FormError } from './common';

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

/** Add server: choose an instance (or enter host and port), then name it. */
export function AddServerFlow({ onCreated }: { onCreated: (server: Server) => void }) {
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
    onSuccess: (server) => {
      qc.invalidateQueries({ queryKey: ['servers'] });
      onCreated(server);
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
          label="Name in Keelson"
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
          {create.isPending ? 'Adding…' : 'Add server'}
        </Button>
      </div>
    </div>
  );
}

export { keys };
