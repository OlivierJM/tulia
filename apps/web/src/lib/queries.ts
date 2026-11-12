import type {
  AuditEvent,
  Connection,
  Finding,
  Member,
  SecretMeta,
  Server,
  SessionInfo,
  SshKey,
} from '@keelson/shared';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { ApiError, api } from './api';

export const keys = {
  session: ['session'] as const,
  setup: ['setup-status'] as const,
  servers: (filters: Record<string, string | undefined> = {}) => ['servers', filters] as const,
  server: (id: string) => ['server', id] as const,
  members: ['members'] as const,
  connections: ['connections'] as const,
  sshKeys: ['ssh-keys'] as const,
  secrets: ['secrets'] as const,
  audit: (filters: Record<string, string | undefined>) => ['audit', filters] as const,
  findings: (filters: Record<string, string | undefined>) => ['findings', filters] as const,
};

export const sessionQuery = queryOptions({
  queryKey: keys.session,
  queryFn: async () => {
    try {
      return await api<SessionInfo>('/auth/session');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return null;
      throw err;
    }
  },
  staleTime: 60_000,
});

export const setupStatusQuery = queryOptions({
  queryKey: keys.setup,
  queryFn: () =>
    api<{ needsSetup: boolean; demoEnabled: boolean; fakeIntegrations: boolean; version: string }>(
      '/setup/status',
    ),
  staleTime: 30_000,
});

export function useSession() {
  return useQuery(sessionQuery);
}

export function useServers(filters: Record<string, string | undefined> = {}) {
  const qs = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v) as [string, string][],
  ).toString();
  return useQuery({
    queryKey: keys.servers(filters),
    queryFn: () => api<{ items: Server[] }>(`/servers${qs ? `?${qs}` : ''}`),
  });
}

export function useServer(id: string) {
  return useQuery({ queryKey: keys.server(id), queryFn: () => api<Server>(`/servers/${id}`) });
}

export function useMembers() {
  return useQuery({ queryKey: keys.members, queryFn: () => api<{ items: Member[] }>('/members') });
}

export function useConnections() {
  return useQuery({
    queryKey: keys.connections,
    queryFn: () => api<{ items: Connection[] }>('/connections'),
  });
}

export function useSshKeys() {
  return useQuery({ queryKey: keys.sshKeys, queryFn: () => api<{ items: SshKey[] }>('/ssh-keys') });
}

export function useSecrets() {
  return useQuery({
    queryKey: keys.secrets,
    queryFn: () => api<{ items: SecretMeta[] }>('/secrets'),
  });
}

export function useFindings(filters: Record<string, string | undefined> = {}) {
  const qs = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v) as [string, string][],
  ).toString();
  return useQuery({
    queryKey: keys.findings(filters),
    queryFn: () => api<{ items: Finding[] }>(`/findings${qs ? `?${qs}` : ''}`),
  });
}

export type { AuditEvent };
