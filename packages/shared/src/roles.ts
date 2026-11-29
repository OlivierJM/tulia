/** Workspace roles and what each may do (Part E.3 memberships). */
export const roles = ['owner', 'admin', 'operator', 'approver', 'auditor'] as const;
export type Role = (typeof roles)[number];

export const permissions = [
  'read',
  'workspace.manage',
  'members.manage',
  'connections.manage',
  'secrets.manage',
  'servers.write',
  'operations.run',
  'backups.download',
  'migrations.write',
  'approvals.decide',
  'audit.export',
] as const;
export type Permission = (typeof permissions)[number];

const matrix: Record<Role, readonly Permission[]> = {
  owner: permissions,
  admin: permissions,
  operator: ['read', 'servers.write', 'operations.run', 'migrations.write', 'secrets.manage'],
  approver: ['read', 'approvals.decide'],
  auditor: ['read', 'audit.export'],
};

export function can(role: Role, permission: Permission): boolean {
  return matrix[role].includes(permission);
}

export const roleDescriptions: Record<Role, string> = {
  owner: 'Full access, including members and connections.',
  admin: 'Full access, including members and connections.',
  operator: 'Adds servers, runs operations and prepares migrations. Cannot approve.',
  approver: 'Reviews and approves plans, steps that replace data, and go-lives.',
  auditor: 'Read-only access plus audit log export.',
};
