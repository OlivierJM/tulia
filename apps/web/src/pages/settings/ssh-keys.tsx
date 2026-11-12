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
import { KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { CopyButton, FormError } from '../../components/common';
import { api, errorMessage } from '../../lib/api';
import { keys, useSshKeys } from '../../lib/queries';
import { usePermission } from '../../lib/shell-data';

export function SshKeysSettings() {
  const sshKeys = useSshKeys();
  const canWrite = usePermission('servers.write');
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/ssh-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Key deleted');
      qc.invalidateQueries({ queryKey: keys.sshKeys });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const items = sshKeys.data?.items ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Private keys are encrypted with the instance master key and never shown again. Keelson
          only uses them for operations from the catalog.
        </p>
        {canWrite ? (
          <Button onClick={() => setOpen(true)}>
            <Plus aria-hidden="true" />
            Add SSH key
          </Button>
        ) : null}
      </div>
      {sshKeys.isLoading ? (
        <Skeleton className="h-32" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={KeyRound}
          title="No SSH keys yet"
          description="Add the private key Keelson should use to reach your servers, for example the Lightsail default key for the region."
          action={canWrite ? <Button onClick={() => setOpen(true)}>Add SSH key</Button> : null}
        />
      ) : (
        <Table>
          <caption className="sr-only">SSH keys</caption>
          <THead>
            <tr>
              <TH>Name</TH>
              <TH>Fingerprint</TH>
              <TH className="hidden md:table-cell">Added</TH>
              <TH>
                <span className="sr-only">Actions</span>
              </TH>
            </tr>
          </THead>
          <TBody>
            {items.map((k) => (
              <TR key={k.id}>
                <TD className="font-medium">{k.name}</TD>
                <TD>
                  <span className="font-mono text-xs">{k.fingerprint}</span>
                  <span className="block text-xs text-muted-foreground">{k.keyType}</span>
                </TD>
                <TD className="hidden text-muted-foreground md:table-cell">
                  <RelativeTime value={k.createdAt} />
                </TD>
                <TD className="text-right">
                  <span className="inline-flex gap-2">
                    <CopyButton value={k.publicKey} label="Copy public key" />
                    {canWrite ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => confirm(`Delete ${k.name}?`) && remove.mutate(k.id)}
                      >
                        Delete
                      </Button>
                    ) : null}
                  </span>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Add SSH key"
          description="Paste an unencrypted OpenSSH private key (ed25519 or RSA)."
        >
          <AddKeyForm onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AddKeyForm({ onDone }: { onDone: (id: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const add = useMutation({
    mutationFn: () => api<{ id: string }>('/ssh-keys', { body: { name, privateKey } }),
    onSuccess: (k) => {
      toast.success('SSH key added');
      setPrivateKey('');
      qc.invalidateQueries({ queryKey: keys.sshKeys });
      onDone(k.id);
    },
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <Field label="Name">
        {(p) => (
          <Input
            {...p}
            placeholder="lightsail-default-eu-central-1"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="Private key" hint="Encrypted before it is stored.">
        {(p) => (
          <Textarea
            {...p}
            rows={8}
            spellCheck={false}
            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            value={privateKey}
            onChange={(e) => setPrivateKey(e.target.value)}
          />
        )}
      </Field>
      <FormError message={add.error ? errorMessage(add.error) : null} />
      <div>
        <Button type="submit" disabled={add.isPending || !name || privateKey.length < 64}>
          Add key
        </Button>
      </div>
    </form>
  );
}
