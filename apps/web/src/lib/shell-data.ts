import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { api } from './api';
import { useApprovals } from './migrations';
import { keys, useServers, useSession } from './queries';

export interface ShellData {
  workspaceName: string;
  workspaces: { id: string; name: string; role: string }[];
  workspaceId: string;
  isDemo: boolean;
  userName: string;
  userEmail: string;
  role: string;
  pendingApprovals: number;
  servers: { id: string; name: string; publicIp?: string | null; region?: string | null }[];
  signOut: () => void;
  switchWorkspace: (id: string) => void;
}

export function useShellData(): ShellData {
  const session = useSession().data;
  const servers = useServers().data?.items ?? [];
  const pending = useApprovals('pending').data?.items.length ?? 0;
  const qc = useQueryClient();
  const navigate = useNavigate();
  return {
    workspaceName: session?.workspace.name ?? 'Workspace',
    workspaces: session?.workspaces ?? [],
    workspaceId: session?.workspace.id ?? '',
    isDemo: session?.workspace.isDemo ?? false,
    userName: session?.user.name ?? '',
    userEmail: session?.user.email ?? '',
    role: session?.role ?? 'auditor',
    pendingApprovals: pending,
    servers,
    signOut: async () => {
      await api('/auth/logout', { method: 'POST' }).catch(() => {});
      qc.clear();
      navigate({ to: '/login', search: { next: undefined } });
    },
    switchWorkspace: async (workspaceId: string) => {
      await api('/auth/switch-workspace', { body: { workspaceId } });
      await qc.invalidateQueries();
      toast.success('Switched workspace');
      navigate({ to: '/' });
    },
  };
}

export function usePermission(permission: string): boolean {
  return useSession().data?.permissions.includes(permission) ?? false;
}

export { keys };
