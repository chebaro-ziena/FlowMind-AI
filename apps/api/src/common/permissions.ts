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
  ConversationRead = 'conversation:read',
  ConversationCreate = 'conversation:create',
  WorkflowRead = 'workflow:read',
  WorkflowCreate = 'workflow:create',
  WorkflowUpdate = 'workflow:update',
  WorkflowDelete = 'workflow:delete',
  WorkflowActivate = 'workflow:activate',
  WorkflowExecute = 'workflow:execute',
  ApprovalRead = 'approval:read',
  ApprovalApprove = 'approval:approve',
  ApprovalReject = 'approval:reject',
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
    PermissionKey.ConversationRead,
    PermissionKey.ConversationCreate,
    PermissionKey.WorkflowRead,
    PermissionKey.WorkflowCreate,
    PermissionKey.WorkflowUpdate,
    PermissionKey.WorkflowDelete,
    PermissionKey.WorkflowActivate,
    PermissionKey.WorkflowExecute,
    PermissionKey.ApprovalRead,
    PermissionKey.ApprovalApprove,
    PermissionKey.ApprovalReject,
  ],
  MANAGER: [
    PermissionKey.OrganizationRead,
    PermissionKey.MembershipRead,
    PermissionKey.DocumentRead,
    PermissionKey.DocumentCreate,
    PermissionKey.DocumentDelete,
    PermissionKey.ConversationRead,
    PermissionKey.ConversationCreate,
    PermissionKey.WorkflowRead,
    PermissionKey.WorkflowCreate,
    PermissionKey.WorkflowUpdate,
    PermissionKey.WorkflowActivate,
    PermissionKey.WorkflowExecute,
    PermissionKey.ApprovalRead,
    PermissionKey.ApprovalApprove,
    PermissionKey.ApprovalReject,
  ],
  EMPLOYEE: [
    PermissionKey.OrganizationRead,
    PermissionKey.DocumentRead,
    PermissionKey.DocumentCreate,
    PermissionKey.ConversationRead,
    PermissionKey.ConversationCreate,
    PermissionKey.WorkflowRead,
    PermissionKey.WorkflowExecute,
    PermissionKey.ApprovalRead,
  ],
  VIEWER: [
    PermissionKey.OrganizationRead,
    PermissionKey.DocumentRead,
    PermissionKey.ConversationRead,
    PermissionKey.WorkflowRead,
    PermissionKey.ApprovalRead,
  ],
};
