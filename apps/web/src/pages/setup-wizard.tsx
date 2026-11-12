import type { SessionInfo } from '@keelson/shared';
import { Button, Card, CardContent, cn, Field, Input } from '@keelson/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Check } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { AddServerFlow } from '../components/add-server';
import { FormError } from '../components/common';
import { AwsConnectForm, GitHubConnectForm } from '../components/connect-forms';
import { TotpEnrollment } from '../components/totp-enrollment';
import { api, errorMessage, fieldErrors, setCsrfToken } from '../lib/api';
import { keys, setupStatusQuery } from '../lib/queries';
import { AuthLayout } from './auth-layout';

const steps = [
  { id: 'account', title: 'Create your workspace' },
  { id: 'aws', title: 'Connect AWS' },
  { id: 'github', title: 'Connect GitHub' },
  { id: 'server', title: 'Add your first server' },
] as const;

function Stepper({ current }: { current: number }) {
  return (
    <ol className="mb-6 flex flex-wrap gap-x-6 gap-y-2" aria-label="Setup progress">
      {steps.map((s, i) => (
        <li
          key={s.id}
          className="flex items-center gap-2 text-sm"
          aria-current={i === current ? 'step' : undefined}
        >
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-full border text-xs font-medium',
              i < current && 'border-accent bg-accent text-accent-foreground',
              i === current && 'border-accent text-accent',
              i > current && 'border-border-strong text-muted-foreground',
            )}
          >
            {i < current ? <Check className="size-3.5" aria-hidden="true" /> : i + 1}
          </span>
          <span className={i === current ? 'font-medium' : 'text-muted-foreground'}>{s.title}</span>
          {i < current ? <span className="sr-only">(done)</span> : null}
        </li>
      ))}
    </ol>
  );
}

function StepCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Card className="shadow-panel">
      <CardContent className="flex flex-col gap-5 p-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {children}
        {footer ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            {footer}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function AccountStep({
  token: initialToken,
  onDone,
}: {
  token?: string | undefined;
  onDone: (s: SessionInfo) => void;
}) {
  const status = useQuery(setupStatusQuery);
  const [form, setForm] = useState({
    token: initialToken ?? '',
    workspaceName: '',
    name: '',
    email: '',
    password: '',
    demo: false,
  });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = fieldErrors(error);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(await api<SessionInfo>('/setup', { body: form }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <StepCard
      title="Create your workspace"
      description="A workspace is your team and its connections. You will be its owner."
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {!initialToken ? (
          <Field
            label="Setup token"
            hint="From the setup link printed in the Keelson container logs (docker compose logs keelson)."
          >
            {(p) => (
              <Input
                {...p}
                value={form.token}
                onChange={(e) => setForm({ ...form, token: e.target.value.trim() })}
              />
            )}
          </Field>
        ) : null}
        <Field label="Workspace name" error={errors.workspaceName}>
          {(p) => (
            <Input
              {...p}
              placeholder="Sekela"
              value={form.workspaceName}
              onChange={(e) => setForm({ ...form, workspaceName: e.target.value })}
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your name" error={errors.name}>
            {(p) => (
              <Input
                {...p}
                autoComplete="name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            )}
          </Field>
          <Field label="Email" error={errors.email}>
            {(p) => (
              <Input
                {...p}
                type="email"
                autoComplete="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Field
          label="Password"
          hint="At least 12 characters. A passphrase works well."
          error={errors.password}
        >
          {(p) => (
            <Input
              {...p}
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          )}
        </Field>
        <label className="flex items-start gap-3 rounded-md border border-border p-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-[var(--accent)]"
            checked={form.demo}
            onChange={(e) => setForm({ ...form, demo: e.target.checked })}
          />
          <span>
            <span className="font-medium">Load demo data</span>
            <span className="block text-muted-foreground">
              A simulated fleet with findings
              {status.data?.fakeIntegrations ? ', fake AWS and GitHub,' : ''} so you can explore
              before connecting real servers.
            </span>
          </span>
        </label>
        <FormError
          message={error && Object.keys(errors).length === 0 ? errorMessage(error) : null}
        />
        <div>
          <Button type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create workspace'}
          </Button>
        </div>
      </form>
    </StepCard>
  );
}

export default function SetupWizardPage() {
  const { token } = useSearch({ from: '/setup' });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [step, setStep] = useState(0);
  const [demo, setDemo] = useState(false);
  const [showTotp, setShowTotp] = useState(false);

  const next = () => setStep((s) => s + 1);
  const finish = () =>
    navigate({ to: '/fleet', search: { q: undefined, status: undefined, add: undefined } });
  const skip = (
    <Button variant="ghost" onClick={next}>
      Skip for now
    </Button>
  );

  return (
    <AuthLayout wide>
      <Stepper current={step} />
      {step === 0 ? (
        <AccountStep
          token={token}
          onDone={(session) => {
            setCsrfToken(session.csrfToken);
            qc.setQueryData(keys.session, session);
            qc.invalidateQueries({ queryKey: keys.setup });
            setDemo(session.workspace.isDemo);
            setShowTotp(true);
            next();
          }}
        />
      ) : null}
      {step >= 1 && showTotp ? (
        <div className="mb-4">
          <TotpEnrollment compact onClose={() => setShowTotp(false)} />
        </div>
      ) : null}
      {step === 1 ? (
        <StepCard
          title="Connect AWS"
          description={
            demo
              ? 'The demo workspace already has a simulated AWS connection. You can continue.'
              : 'Keelson reads your Lightsail instances and, during cutover, moves the static IP. Use a dedicated IAM user.'
          }
          footer={
            <>
              {skip}
              <Button onClick={next}>Continue</Button>
            </>
          }
        >
          {demo ? null : <AwsConnectForm />}
        </StepCard>
      ) : null}
      {step === 2 ? (
        <StepCard
          title="Connect GitHub (optional)"
          description="Needed for rehearsals and cutover: Keelson updates deploy variables and dispatches the rehearsal workflow."
          footer={
            <>
              {skip}
              <Button onClick={next}>Continue</Button>
            </>
          }
        >
          {demo ? (
            <p className="text-sm text-muted-foreground">
              The demo workspace already has a simulated GitHub connection.
            </p>
          ) : (
            <GitHubConnectForm />
          )}
        </StepCard>
      ) : null}
      {step === 3 ? (
        <StepCard
          title="Add your first server"
          description="Pick a Lightsail instance or enter its address. Keelson only reads the server until you approve a plan."
          footer={
            <>
              <Button variant="ghost" onClick={finish}>
                Skip for now
              </Button>
              <span className="text-xs text-muted-foreground">
                Everything you skip can be finished in Settings.
              </span>
            </>
          }
        >
          <AddServerFlow onCreated={() => finish()} />
        </StepCard>
      ) : null}
    </AuthLayout>
  );
}
