import {
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  RelativeTime,
  Skeleton,
  Table,
  TBody,
  TD,
  Textarea,
  TH,
  THead,
  TR,
} from '@keelson/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LockKeyhole, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { FormError } from '../../components/common';
import { api, errorMessage } from '../../lib/api';
import { keys, useSecrets } from '../../lib/queries';
import { usePermission } from '../../lib/shell-data';

export function SecretsSettings() {
  const secrets = useSecrets();
  const canManage = usePermission('secrets.manage');
  const [editing, setEditing] = useState<string | null>(null);
  const items = secrets.data?.items ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Values go in and never come out: Keelson shows only names and versions. Operations read
          them in memory when they run.
        </p>
        {canManage ? (
          <Button onClick={() => setEditing('')}>
            <Plus aria-hidden="true" />
            Add secret
          </Button>
        ) : null}
      </div>
      {secrets.isLoading ? (
        <Skeleton className="h-32" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={LockKeyhole}
          title="No secrets yet"
          description="Store values operations need, such as an IPsec pre-shared key. Transferred .env files and TLS keys never land here in plain text."
        />
      ) : (
        <Table>
          <caption className="sr-only">Secrets</caption>
          <THead>
            <tr>
              <TH>Name</TH>
              <TH>Version</TH>
              <TH className="hidden md:table-cell">Updated</TH>
              <TH>
                <span className="sr-only">Actions</span>
              </TH>
            </tr>
          </THead>
          <TBody>
            {items.map((s) => (
              <TR key={s.id}>
                <TD>
                  <span className="font-mono text-sm">{s.name}</span>
                  {s.description ? (
                    <span className="block text-xs text-muted-foreground">{s.description}</span>
                  ) : null}
                </TD>
                <TD>v{s.version}</TD>
                <TD className="hidden text-muted-foreground md:table-cell">
                  <RelativeTime value={s.updatedAt} />
                </TD>
                <TD className="text-right">
                  {canManage ? (
                    <Button variant="ghost" size="sm" onClick={() => setEditing(s.name)}>
                      Rotate
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent
          title={editing ? `Rotate ${editing}` : 'Add secret'}
          description="The new value replaces the old one and the version goes up."
        >
          {editing !== null ? <SecretForm name={editing} onDone={() => setEditing(null)} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SecretForm({ name: initialName, onDone }: { name: string; onDone: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(initialName);
  const [value, setValue] = useState('');
  const save = useMutation({
    mutationFn: () => api('/secrets', { method: 'PUT', body: { name, value } }),
    onSuccess: () => {
      toast.success('Secret saved');
      qc.invalidateQueries({ queryKey: keys.secrets });
      onDone();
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
      <Field label="Name">
        {(p) => (
          <Input
            {...p}
            disabled={Boolean(initialName)}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="Value">
        {(p) => (
          <Textarea
            {...p}
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </Field>
      <FormError message={save.error ? errorMessage(save.error) : null} />
      <div>
        <Button type="submit" disabled={save.isPending || !name || !value}>
          Save secret
        </Button>
      </div>
    </form>
  );
}
