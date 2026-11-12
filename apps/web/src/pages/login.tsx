import type { SessionInfo } from '@keelson/shared';
import { Button, Card, CardContent, CardHeader, Field, Input } from '@keelson/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { FormError } from '../components/common';
import { ApiError, api } from '../lib/api';
import { keys } from '../lib/queries';
import { AuthLayout } from './auth-layout';

export default function LoginPage() {
  const navigate = useNavigate();
  const search = useSearch({ from: '/login' });
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session = await api<SessionInfo>('/auth/login', {
        body: { email, password, ...(needTotp ? { totp } : {}) },
      });
      qc.setQueryData(keys.session, session);
      navigate({ to: search.next ?? '/' });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'totp_required') {
        setNeedTotp(true);
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <Card className="shadow-panel">
        <CardHeader>
          <h1 className="text-lg font-semibold">Sign in</h1>
          <p className="text-sm text-muted-foreground">
            Use the account your workspace owner created for you.
          </p>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
            <Field label="Email">
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              )}
            </Field>
            <Field label="Password">
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              )}
            </Field>
            {needTotp ? (
              <Field
                label="Authentication code"
                hint="The 6-digit code from your authenticator app."
              >
                {(p) => (
                  <Input
                    {...p}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    autoFocus
                    value={totp}
                    onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
                  />
                )}
              </Field>
            ) : null}
            <FormError message={error} />
            <Button type="submit" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
            <p className="text-xs text-muted-foreground">
              Locked out? An owner can reset your password with{' '}
              <code className="font-mono">keelson create-admin</code>.
            </p>
          </form>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
