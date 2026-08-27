import { PermissionKey } from './permissions';

/**
 * Resolved tenant context for the current request, attached by
 * OrganizationMembershipGuard after verifying the authenticated user belongs
 * to the :organizationId in the route. Downstream code must never derive
 * this from client input directly.
 */
export interface MembershipContext {
  membershipId: string;
  organizationId: string;
  userId: string;
  role: {
    id: string;
    name: string;
  };
  permissions: PermissionKey[];
}
