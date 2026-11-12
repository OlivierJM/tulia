import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger } from '@keelson/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ConnectionsSettings } from './connections';
import { MembersSettings } from './members';
import { NotificationsSettings } from './notifications';
import { SecretsSettings } from './secrets';
import { SshKeysSettings } from './ssh-keys';
import { SystemSettings } from './system';
import { WorkspaceSettings } from './workspace';

const tabs = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'members', label: 'Members and roles' },
  { id: 'connections', label: 'Connections' },
  { id: 'ssh-keys', label: 'SSH keys' },
  { id: 'secrets', label: 'Secrets' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'system', label: 'System' },
] as const;

export default function SettingsPage() {
  const { tab } = useSearch({ from: '/app/settings' });
  const navigate = useNavigate({ from: '/settings' });
  const current = tabs.some((t) => t.id === tab) ? (tab as string) : 'workspace';
  return (
    <>
      <PageHeader
        title="Settings"
        description="Workspace, people, connections and the health of this Keelson instance."
      />
      <Tabs
        value={current}
        onValueChange={(v) => navigate({ search: { tab: v === 'workspace' ? undefined : v } })}
      >
        <TabsList>
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="workspace">
          <WorkspaceSettings />
        </TabsContent>
        <TabsContent value="members">
          <MembersSettings />
        </TabsContent>
        <TabsContent value="connections">
          <ConnectionsSettings />
        </TabsContent>
        <TabsContent value="ssh-keys">
          <SshKeysSettings />
        </TabsContent>
        <TabsContent value="secrets">
          <SecretsSettings />
        </TabsContent>
        <TabsContent value="notifications">
          <NotificationsSettings />
        </TabsContent>
        <TabsContent value="system">
          <SystemSettings />
        </TabsContent>
      </Tabs>
    </>
  );
}
