import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Skeleton,
  Textarea,
} from '@tulia/ui';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FormError } from '../../components/common';
import { TotpEnrollment } from '../../components/totp-enrollment';
import { useAdvisor } from '../../lib/advisor';
import { api, errorMessage } from '../../lib/api';
import { keys, useSession } from '../../lib/queries';
import { usePermission } from '../../lib/shell-data';

export interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
  isDemo: boolean;
  settings: {
    remoteAllowlist: string[];
    approvalTtlHours: number;
    aiAdvisor: boolean;
    aiModel?: string;
    notifications: { emailRecipients: string[]; events: string[] };
  };
}

export function useWorkspace() {
  return useQuery({ queryKey: ['workspace'], queryFn: () => api<WorkspaceInfo>('/workspace') });
}

export function WorkspaceSettings() {
  const ws = useWorkspace();
  const session = useSession();
  const canManage = usePermission('workspace.manage');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [allowlist, setAllowlist] = useState('');
  const [ttl, setTtl] = useState('72');
  useEffect(() => {
    if (ws.data) {
      setName(ws.data.name);
      setAllowlist(ws.data.settings.remoteAllowlist.join('\n'));
      setTtl(String(ws.data.settings.approvalTtlHours));
    }
  }, [ws.data]);
  const save = useMutation({
    mutationFn: () =>
      api('/workspace', {
        method: 'PATCH',
        body: {
          name,
          remoteAllowlist: allowlist.split(/\s+/).filter(Boolean),
          approvalTtlHours: Number(ttl),
        },
      }),
    onSuccess: () => {
      toast.success('Workspace saved');
      qc.invalidateQueries({ queryKey: ['workspace'] });
      qc.invalidateQueries({ queryKey: keys.session });
    },
  });
  if (ws.isLoading) return <Skeleton className="h-64" />;
  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
      <Card>
        <CardHeader>
          <CardTitle>Workspace</CardTitle>
          <CardDescription>
            Changes only reach real servers listed under Allowed servers, and only when
            TULIA_ALLOW_REMOTE=1.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <Field label="Name">
              {(p) => (
                <Input
                  {...p}
                  disabled={!canManage}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </Field>
            <p className="-mt-2 text-xs text-muted-foreground">
              Slug, for the <span className="font-mono">tulia</span> command line:{' '}
              <span className="font-mono">{ws.data?.slug}</span>
            </p>
            <Field
              label="Allowed servers"
              hint="Host names or IP addresses Tulia may connect to, one per line."
            >
              {(p) => (
                <Textarea
                  {...p}
                  disabled={!canManage}
                  value={allowlist}
                  onChange={(e) => setAllowlist(e.target.value)}
                />
              )}
            </Field>
            <Field label="Approvals expire after (hours)">
              {(p) => (
                <Input
                  {...p}
                  className="w-32"
                  inputMode="numeric"
                  disabled={!canManage}
                  value={ttl}
                  onChange={(e) => setTtl(e.target.value)}
                />
              )}
            </Field>
            <FormError message={save.error ? errorMessage(save.error) : null} />
            {canManage ? (
              <div>
                <Button type="submit" disabled={save.isPending}>
                  Save changes
                </Button>
              </div>
            ) : null}
          </form>
        </CardContent>
      </Card>
      <div className="flex flex-col gap-4">
        <AdvisorSetting
          enabled={ws.data?.settings.aiAdvisor ?? false}
          model={ws.data?.settings.aiModel ?? ''}
          canManage={canManage}
        />
        <h2 className="text-sm font-semibold">Your account</h2>
        {session.data?.user.totpEnabled ? (
          <p className="text-sm text-muted-foreground">
            Two-factor authentication is on for {session.data.user.email}.
          </p>
        ) : (
          <TotpEnrollment />
        )}
      </div>
    </div>
  );
}

/** The optional AI advisor switch (ADR 0013): shown only when the instance enables the feature. */
function AdvisorSetting({
  enabled,
  model,
  canManage,
}: {
  enabled: boolean;
  model: string;
  canManage: boolean;
}) {
  const advisor = useAdvisor();
  const qc = useQueryClient();
  const [on, setOn] = useState(enabled);
  useEffect(() => setOn(enabled), [enabled]);
  const [modelDraft, setModelDraft] = useState(model);
  useEffect(() => setModelDraft(model), [model]);
  const saveModel = useMutation({
    mutationFn: () => api('/workspace', { method: 'PATCH', body: { aiModel: modelDraft.trim() } }),
    onSuccess: () => {
      toast.success(
        modelDraft.trim()
          ? `Advisor model set to ${modelDraft.trim()}`
          : 'Using the instance default model',
      );
      qc.invalidateQueries({ queryKey: ['workspace'] });
      qc.invalidateQueries({ queryKey: ['advisor'] });
    },
  });
  const toggle = useMutation({
    mutationFn: (aiAdvisor: boolean) => api('/workspace', { method: 'PATCH', body: { aiAdvisor } }),
    onSuccess: (_d, on) => {
      toast.success(on ? 'AI advisor switched on' : 'AI advisor switched off');
      qc.invalidateQueries({ queryKey: ['workspace'] });
      qc.invalidateQueries({ queryKey: ['advisor'] });
    },
    onError: (e, requested) => {
      setOn(!requested);
      toast.error(errorMessage(e));
    },
  });
  if (!advisor.data?.available) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>AI advisor</CardTitle>
        <CardDescription>
          Adds an Explain button to issues. The issue is sent with secrets, IP addresses, e-mail
          addresses and server names removed; the answer is text only and nothing is run.
          {advisor.data.provider === 'fake' ? ' This instance uses a simulated advisor.' : ''}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-accent)]"
            checked={on}
            disabled={!canManage}
            onChange={(e) => {
              setOn(e.target.checked);
              toggle.mutate(e.target.checked);
            }}
          />
          Explain issues with the AI advisor
        </label>
        {advisor.data.provider === 'openrouter' ? (
          <form
            className="mt-4 flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              saveModel.mutate();
            }}
          >
            <Field
              label="Model (OpenRouter)"
              hint={`Any model name from openrouter.ai/models that supports structured outputs. Empty uses the instance default, ${advisor.data.defaultModel}.`}
            >
              {(p) => (
                <Input
                  {...p}
                  autoComplete="off"
                  placeholder={advisor.data?.defaultModel ?? ''}
                  disabled={!canManage}
                  value={modelDraft}
                  onChange={(e) => setModelDraft(e.target.value)}
                />
              )}
            </Field>
            <FormError message={saveModel.error ? errorMessage(saveModel.error) : null} />
            {canManage ? (
              <div>
                <Button type="submit" size="sm" variant="secondary" disabled={saveModel.isPending}>
                  Save model
                </Button>
              </div>
            ) : null}
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}
