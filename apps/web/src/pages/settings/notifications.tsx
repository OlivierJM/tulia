import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Textarea,
} from '@keelson/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FormError } from '../../components/common';
import { SlackConnectForm } from '../../components/connect-forms';
import { api, errorMessage } from '../../lib/api';
import { usePermission } from '../../lib/shell-data';
import { useWorkspace } from './workspace';

const events = [
  { id: 'approval.requested', label: 'An approval is requested' },
  { id: 'run.failed', label: 'A run fails' },
  { id: 'rehearsal.result', label: 'A rehearsal finishes' },
  { id: 'cutover.started', label: 'A cutover starts, finishes or is rolled back' },
  { id: 'policy.non_compliant', label: 'A server falls below the PHP policy' },
];

export function NotificationsSettings() {
  const ws = useWorkspace();
  const canManage = usePermission('workspace.manage');
  const qc = useQueryClient();
  const [recipients, setRecipients] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    if (ws.data) {
      setRecipients(ws.data.settings.notifications.emailRecipients.join('\n'));
      setSelected(
        ws.data.settings.notifications.events.length
          ? ws.data.settings.notifications.events
          : events.map((e) => e.id),
      );
    }
  }, [ws.data]);
  const save = useMutation({
    mutationFn: () =>
      api('/workspace', {
        method: 'PATCH',
        body: {
          notifications: {
            emailRecipients: recipients.split(/[\s,]+/).filter(Boolean),
            events: selected,
          },
        },
      }),
    onSuccess: () => {
      toast.success('Notification settings saved');
      qc.invalidateQueries({ queryKey: ['workspace'] });
    },
  });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>What to send</CardTitle>
          <CardDescription>
            Email needs KEELSON_SMTP_URL on the server. Slack uses the webhook below.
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
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">Events</legend>
              {events.map((ev) => (
                <label key={ev.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--accent)]"
                    disabled={!canManage}
                    checked={selected.includes(ev.id)}
                    onChange={(e) =>
                      setSelected((s) =>
                        e.target.checked ? [...s, ev.id] : s.filter((x) => x !== ev.id),
                      )
                    }
                  />
                  {ev.label}
                </label>
              ))}
            </fieldset>
            <Field label="Email recipients" hint="One address per line.">
              {(p) => (
                <Textarea
                  {...p}
                  disabled={!canManage}
                  value={recipients}
                  onChange={(e) => setRecipients(e.target.value)}
                />
              )}
            </Field>
            <FormError message={save.error ? errorMessage(save.error) : null} />
            {canManage ? (
              <div>
                <Button type="submit" disabled={save.isPending}>
                  Save
                </Button>
              </div>
            ) : null}
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Slack</CardTitle>
          <CardDescription>The Sekela team uses #devops.</CardDescription>
        </CardHeader>
        <CardContent>
          {canManage ? (
            <SlackConnectForm />
          ) : (
            <p className="text-sm text-muted-foreground">Only admins can change Slack.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
