/**
 * Data the shell needs on every page (workspace, user, counters, server list for the palette).
 * Phase 0 returns placeholders; Phase 1 wires it to the API session.
 */
export interface ShellData {
  workspaceName: string;
  userName: string;
  userEmail: string;
  pendingApprovals: number;
  servers: { id: string; name: string; publicIp?: string | null; region?: string | null }[];
  signOut: () => void;
}

export function useShellData(): ShellData {
  return {
    workspaceName: 'Workspace',
    userName: 'Owner',
    userEmail: '',
    pendingApprovals: 0,
    servers: [],
    signOut: () => {},
  };
}
