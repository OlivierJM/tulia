import { Button, Card, CardContent, Field, Input } from '@keelson/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api';
import { keys } from '../lib/queries';
import { CodeBlock, CopyButton, FormError } from './common';

/** Offers two-factor enrollment: shows the secret once, then asks for a code to confirm. */
export function TotpEnrollment({
  compact = false,
  onClose,
}: {
  compact?: boolean;
  onClose?: () => void;
}) {
  const qc = useQueryClient();
  const [enroll, setEnroll] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!enroll) {
    return (
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 p-4">
          <ShieldCheck className="size-5 text-accent" aria-hidden="true" />
          <p className="flex-1 text-sm">
            <span className="font-medium">
              Protect your account with two-factor authentication.
            </span>{' '}
            <span className="text-muted-foreground">Recommended for owners and approvers.</span>
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={async () => {
              try {
                setEnroll(await api('/auth/totp/enroll', { method: 'POST' }));
              } catch (err) {
                toast.error(errorMessage(err));
              }
            }}
          >
            Set up
          </Button>
          {compact && onClose ? (
            <Button size="sm" variant="ghost" onClick={onClose}>
              Not now
            </Button>
          ) : null}
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardContent className="flex flex-col gap-4 p-4">
        <p className="text-sm">
          Add this key to your authenticator app (manual entry, time-based), or open the link on
          your phone.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <CodeBlock className="flex-1 py-2">{enroll.secret.match(/.{1,4}/g)?.join(' ')}</CodeBlock>
          <CopyButton value={enroll.secret} label="Copy key" />
        </div>
        <a className="text-sm text-accent underline" href={enroll.otpauthUrl}>
          Open in authenticator app
        </a>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api('/auth/totp/verify', { body: { code } });
              toast.success('Two-factor authentication is on');
              qc.invalidateQueries({ queryKey: keys.session });
              onClose?.();
              setEnroll(null);
            } catch (err) {
              setError(errorMessage(err));
            }
          }}
        >
          <Field label="6-digit code">
            {(p) => (
              <Input
                {...p}
                className="w-32"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
            )}
          </Field>
          <Button type="submit" disabled={code.length !== 6}>
            Turn on
          </Button>
        </form>
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}
