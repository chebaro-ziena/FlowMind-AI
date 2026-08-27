export enum PermissionKey {
  OrganizationRead = 'organization:read',
  OrganizationUpdate = 'organization:update',
  OrganizationDelete = 'organization:delete',
  MembershipRead = 'membership:read',
  MembershipCreate = 'membership:create',
  MembershipUpdate = 'membership:update',
  MembershipDelete = 'membership:delete',
  DocumentRead = 'document:read',
  DocumentCreate = 'document:create',
  DocumentDelete = 'document:delete',
}

export const ROLE_NAMES = ['ADMIN', 'MANAGER', 'EMPLOYEE', 'VIEWER'] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

/**
 * Single source of truth for role -> permission assignment.
 * Consumed by the seed script (to populate Role/Permission rows) and by
 * documentation. Runtime authorization always re-reads the DB-stored
 * membership -> role -> permissions chain rather than trusting this constant,
 * so the database stays authoritative.
 */
export const ROLE_PERMISSIONS: Record<RoleName, PermissionKey[]> = {
  ADMIN: [
    PermissionKey.OrganizationRead,
    PermissionKey.OrganizationUpdate,
    PermissionKey.OrganizationDelete,
    PermissionKey.MembershipRead,
    PermissionKey.MembershipCreate,
    PermissionKey.MembershipUpdate,
    PermissionKey.MembershipDelete,
    PermissionKey.DocumentRead,
    PermissionKey.DocumentCreate,
    PermissionKey.DocumentDelete,
  ],
  MANAGER: [
    PermissionKey.OrganizationRead,
    PermissionKey.MembershipRead,
    PermissionKey.DocumentRead,
    PermissionKey.DocumentCreate,
    PermissionKey.DocumentDelete,
  ],
  EMPLOYEE: [
    PermissionKey.OrganizationRead,
    PermissionKey.DocumentRead,
    PermissionKey.DocumentCreate,
  ],
  VIEWER: [PermissionKey.OrganizationRead, PermissionKey.DocumentRead],
};
