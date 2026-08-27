import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PermissionKey } from '../permissions';

/**
 * Resolves and verifies tenant context for routes carrying an
 * :organizationId route param. Establishes
 *   authenticatedUser -> membership -> requestedOrganization
 * server-side, on every request, from the database. Never trusts a
 * client-supplied organization ID beyond using it as a lookup key.
 *
 * Must run after JwtAuthGuard (needs request.user) and before
 * PermissionsGuard (which relies on request.membership).
 */
@Injectable()
export class OrganizationMembershipGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const organizationId: string | undefined = request.params?.organizationId;
    const userId: string | undefined = request.user?.id;

    if (!organizationId || !userId) {
      throw new ForbiddenException('NOT_A_MEMBER');
    }

    const membership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      include: { role: { include: { permissions: true } } },
    });

    if (!membership) {
      throw new ForbiddenException('NOT_A_MEMBER');
    }

    request.membership = {
      membershipId: membership.id,
      organizationId: membership.organizationId,
      userId: membership.userId,
      role: { id: membership.role.id, name: membership.role.name },
      permissions: membership.role.permissions.map(
        (permission) => permission.key as PermissionKey,
      ),
    };

    return true;
  }
}
