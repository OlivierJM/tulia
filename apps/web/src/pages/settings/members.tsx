import { type Role, roleDescriptions, roles } from '@keelson/shared';
import {
  Button,
  Dialog,
  DialogContent,
  Field,
  Input,
  RelativeTime,
  Skeleton,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@keelson/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { FormError, Select } from '../../components/common';
import { api, errorMessage, fieldErrors } from '../../lib/api';
import { keys, useMembers, useSession } from '../../lib/queries';
import { usePermission } from '../../lib/shell-data';

export function MembersSettings() {
  const members = useMembers();
  const me = useSession().data?.user.id;
  const canManage = usePermission('members.manage');
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: Role }) =>
      api(`/members/${id}`, { method: 'PATCH', body: { role } }),
    onSuccess: () => {
      toast.success('Role updated');
      qc.invalidateQueries({ queryKey: keys.members });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/members/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Member removed');
      qc.invalidateQueries({ queryKey: keys.members });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <dl className="grid max-w-3xl gap-2 text-sm sm:grid-cols-2">
          {roles.map((r) => (
            <div key={r}>
              <dt className="font-medium capitalize">{r}</dt>
              <dd className="text-muted-foreground">{roleDescriptions[r]}</dd>
            </div>
          ))}
        </dl>
        {canManage ? (
          <Button onClick={() => setOpen(true)}>
            <UserPlus aria-hidden="true" />
            Add member
          </Button>
        ) : null}
      </div>
      {members.isLoading ? (
        <Skeleton className="h-40" />
      ) : (
        <Table>
          <caption className="sr-only">Members</caption>
          <THead>
            <tr>
              <TH>Name</TH>
              <TH>Role</TH>
              <TH className="hidden md:table-cell">Two-factor</TH>
              <TH className="hidden md:table-cell">Last sign-in</TH>
              <TH>
                <span className="sr-only">Actions</span>
              </TH>
            </tr>
          </THead>
          <TBody>
            {(members.data?.items ?? []).map((m) => (
              <TR key={m.id}>
                <TD>
                  <span className="font-medium">{m.name}</span>
                  <span className="block text-xs text-muted-foreground">{m.email}</span>
                </TD>
                <TD>
                  {canManage && m.userId !== me ? (
                    <Select
                      aria-label={`Role for ${m.name}`}
                      className="w-36"
                      value={m.role}
                      onChange={(e) =>
                        changeRole.mutate({ id: m.id, role: e.target.value as Role })
                      }
                    >
                      {roles.map((r) => (
                        <option key={r} value={r}>
                          {r.charAt(0).toUpperCase() + r.slice(1)}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <span className="capitalize">{m.role}</span>
                  )}
                </TD>
                <TD className="hidden md:table-cell">{m.totpEnabled ? 'On' : 'Off'}</TD>
                <TD className="hidden text-muted-foreground md:table-cell">
                  <RelativeTime value={m.lastLoginAt} />
                </TD>
                <TD className="text-right">
                  {canManage && m.userId !== me ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        confirm(`Remove ${m.name} from this workspace?`) && remove.mutate(m.id)
                      }
                    >
                      Remove
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Add member"
          description="They sign in with this email and the password you set. Share it privately; they can turn on two-factor after signing in."
        >
          <AddMemberForm onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AddMemberForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', email: '', role: 'operator' as Role, password: '' });
  const add = useMutation({
    mutationFn: () => api('/members', { body: form }),
    onSuccess: () => {
      toast.success('Member added');
      qc.invalidateQueries({ queryKey: keys.members });
      onDone();
    },
  });
  const errors = fieldErrors(add.error);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <Field label="Name" error={errors.name}>
        {(p) => (
          <Input
            {...p}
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
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        )}
      </Field>
      <Field label="Role">
        {(p) => (
          <Select
            {...p}
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {r.charAt(0).toUpperCase() + r.slice(1)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Initial password" hint="At least 12 characters." error={errors.password}>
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
      <FormError
        message={add.error && Object.keys(errors).length === 0 ? errorMessage(add.error) : null}
      />
      <div>
        <Button type="submit" disabled={add.isPending}>
          Add member
        </Button>
      </div>
    </form>
  );
}
