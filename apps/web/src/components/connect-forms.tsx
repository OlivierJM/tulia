import type { Connection } from '@keelson/shared';
import { Badge, Button, Field, Input, StatusBadge } from '@keelson/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { keys } from '../lib/queries';
import { CodeBlock, CopyButton, FormError } from './common';

type SaveResult = { connection: Connection; test: { ok: boolean; message: string } };

function TestResult({ result }: { result: SaveResult['test'] | null }) {
  if (!result) return null;
  return (
    <div role="status" className="flex items-start gap-2 text-sm">
      <StatusBadge
        status={result.ok ? 'healthy' : 'blocked'}
        label={result.ok ? 'Connected' : 'Failed'}
      />
      <span className="text-muted-foreground">{result.message}</span>
    </div>
  );
}

export function AwsConnectForm({ onSaved }: { onSaved?: (r: SaveResult) => void }) {
  const qc = useQueryClient();
  const policy = useQuery({
    queryKey: ['aws-policy'],
    queryFn: () => api<{ policy: unknown }>('/integrations/aws/policy'),
  });
  const [form, setForm] = useState({
    accessKeyId: '',
    secretAccessKey: '',
    region: 'eu-central-1',
  });
  const [result, setResult] = useState<SaveResult['test'] | null>(null);
  const save = useMutation({
    mutationFn: () => api<SaveResult>('/connections/aws', { method: 'PUT', body: form }),
    onSuccess: (r) => {
      setResult(r.test);
      setForm((f) => ({ ...f, secretAccessKey: '' }));
      qc.invalidateQueries({ queryKey: keys.connections });
      onSaved?.(r);
    },
  });
  const policyJson = policy.data ? JSON.stringify(policy.data.policy, null, 2) : '';
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm">
            Create an IAM user for Keelson with only this policy, then create an access key for it.
          </p>
          {policyJson ? <CopyButton value={policyJson} label="Copy policy" /> : null}
        </div>
        <CodeBlock className="max-h-56">{policyJson || 'Loading policy…'}</CodeBlock>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Access key ID">
          {(p) => (
            <Input
              {...p}
              autoComplete="off"
              spellCheck={false}
              value={form.accessKeyId}
              onChange={(e) => setForm({ ...form, accessKeyId: e.target.value.trim() })}
            />
          )}
        </Field>
        <Field label="Region" hint="Where your Lightsail servers run.">
          {(p) => (
            <Input
              {...p}
              value={form.region}
              onChange={(e) => setForm({ ...form, region: e.target.value.trim() })}
            />
          )}
        </Field>
      </div>
      <Field label="Secret access key" hint="Stored encrypted. Keelson never shows it again.">
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="off"
            value={form.secretAccessKey}
            onChange={(e) => setForm({ ...form, secretAccessKey: e.target.value.trim() })}
          />
        )}
      </Field>
      <FormError message={save.error ? errorMessage(save.error) : null} />
      <TestResult result={result} />
      <div>
        <Button
          type="submit"
          disabled={save.isPending || !form.accessKeyId || !form.secretAccessKey}
        >
          {save.isPending ? 'Testing…' : 'Save and test connection'}
        </Button>
      </div>
    </form>
  );
}

export function GitHubConnectForm({ onSaved }: { onSaved?: (r: SaveResult) => void }) {
  const qc = useQueryClient();
  const perms = useQuery({
    queryKey: ['github-perms'],
    queryFn: () =>
      api<{ permissions: { permission: string; access: string; why: string }[] }>(
        '/integrations/github/permissions',
      ),
  });
  const [token, setToken] = useState('');
  const [repos, setRepos] = useState('Support-Education/sekela_backend');
  const [result, setResult] = useState<SaveResult['test'] | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<SaveResult>('/connections/github', {
        method: 'PUT',
        body: { token, repos: repos.split(/[\s,]+/).filter(Boolean) },
      }),
    onSuccess: (r) => {
      setResult(r.test);
      setToken('');
      qc.invalidateQueries({ queryKey: keys.connections });
      onSaved?.(r);
    },
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-sm">
        Create a fine-grained token limited to the app repositories, with these permissions:
      </p>
      <ul className="flex flex-col gap-2 text-sm">
        {(perms.data?.permissions ?? []).map((p) => (
          <li key={p.permission} className="flex flex-wrap items-baseline gap-2">
            <span className="font-medium">{p.permission}</span>
            <Badge variant="outline">{p.access}</Badge>
            <span className="text-muted-foreground">{p.why}</span>
          </li>
        ))}
      </ul>
      <Field label="Fine-grained token" hint="Stored encrypted. Keelson never shows it again.">
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value.trim())}
          />
        )}
      </Field>
      <Field label="Repositories" hint="owner/name, separated by commas.">
        {(p) => <Input {...p} value={repos} onChange={(e) => setRepos(e.target.value)} />}
      </Field>
      <FormError message={save.error ? errorMessage(save.error) : null} />
      <TestResult result={result} />
      <div>
        <Button type="submit" disabled={save.isPending || token.length < 20}>
          {save.isPending ? 'Testing…' : 'Save and test connection'}
        </Button>
      </div>
    </form>
  );
}

export function SlackConnectForm() {
  const qc = useQueryClient();
  const [webhookUrl, setWebhookUrl] = useState('');
  const [channel, setChannel] = useState('#devops');
  const [result, setResult] = useState<SaveResult['test'] | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<SaveResult>('/connections/slack', { method: 'PUT', body: { webhookUrl, channel } }),
    onSuccess: (r) => {
      setResult(r.test);
      setWebhookUrl('');
      qc.invalidateQueries({ queryKey: keys.connections });
    },
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
        <Field label="Incoming webhook URL" hint="Stored encrypted.">
          {(p) => (
            <Input
              {...p}
              type="password"
              autoComplete="off"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value.trim())}
            />
          )}
        </Field>
        <Field label="Channel">
          {(p) => <Input {...p} value={channel} onChange={(e) => setChannel(e.target.value)} />}
        </Field>
      </div>
      <FormError message={save.error ? errorMessage(save.error) : null} />
      <TestResult result={result} />
      <div>
        <Button type="submit" variant="secondary" disabled={save.isPending || !webhookUrl}>
          {save.isPending ? 'Sending…' : 'Save and send a test message'}
        </Button>
      </div>
    </form>
  );
}
