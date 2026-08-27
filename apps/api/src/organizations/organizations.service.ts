import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RoleName } from '../common/permissions';
import { CreateOrganizationDto } from './dto/create-organization.dto';

@Injectable()
export class OrganizationsService {
  constructor(private readonly prisma: PrismaService) {}

  private slugify(name: string): string {
    const base = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    return base || 'org';
  }

  async createOrganization(userId: string, dto: CreateOrganizationDto) {
    const adminRole = await this.prisma.role.findUnique({
      where: { name: 'ADMIN' },
    });
    if (!adminRole) {
      throw new NotFoundException('ADMIN_ROLE_NOT_SEEDED');
    }

    const baseSlug = this.slugify(dto.name);

    return this.prisma.$transaction(async (tx) => {
      let slug = baseSlug;
      let attempt = 0;
      // Retry with a short random suffix on slug collision.
      while (await tx.organization.findUnique({ where: { slug } })) {
        attempt += 1;
        slug = `${baseSlug}-${randomUUID().slice(0, 6)}`;
        if (attempt > 5) {
          throw new ConflictException('COULD_NOT_ALLOCATE_ORG_SLUG');
        }
      }

      const organization = await tx.organization.create({
        data: { name: dto.name, slug },
      });

      await tx.membership.create({
        data: {
          userId,
          organizationId: organization.id,
          roleId: adminRole.id,
        },
      });

      return organization;
    });
  }

  async listOrganizationsForUser(userId: string) {
    return this.prisma.organization.findMany({
      where: { memberships: { some: { userId } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Caller must already hold a verified MembershipContext for this org. */
  async getOrganization(organizationId: string) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
    });
    if (!organization) {
      throw new NotFoundException('ORGANIZATION_NOT_FOUND');
    }
    return organization;
  }

  async listMembers(organizationId: string) {
    const memberships = await this.prisma.membership.findMany({
      where: { organizationId },
      include: {
        user: { select: { id: true, email: true, name: true } },
        role: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    return memberships.map((membership) => ({
      membershipId: membership.id,
      user: membership.user,
      role: membership.role,
      createdAt: membership.createdAt,
    }));
  }

  private async countAdmins(organizationId: string): Promise<number> {
    return this.prisma.membership.count({
      where: { organizationId, role: { name: 'ADMIN' } },
    });
  }

  async updateMemberRole(
    organizationId: string,
    targetUserId: string,
    newRole: RoleName,
  ) {
    const targetMembership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId: targetUserId, organizationId } },
      include: { role: true },
    });

    if (!targetMembership) {
      throw new NotFoundException('MEMBER_NOT_FOUND');
    }

    if (targetMembership.role.name === 'ADMIN' && newRole !== 'ADMIN') {
      const adminCount = await this.countAdmins(organizationId);
      if (adminCount <= 1) {
        throw new ConflictException('CANNOT_DEMOTE_LAST_ADMIN');
      }
    }

    const role = await this.prisma.role.findUniqueOrThrow({
      where: { name: newRole },
    });

    const updated = await this.prisma.membership.update({
      where: { id: targetMembership.id },
      data: { roleId: role.id },
      include: {
        user: { select: { id: true, email: true, name: true } },
        role: { select: { id: true, name: true } },
      },
    });

    return {
      membershipId: updated.id,
      user: updated.user,
      role: updated.role,
      createdAt: updated.createdAt,
    };
  }

  async removeMember(organizationId: string, targetUserId: string) {
    const targetMembership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId: targetUserId, organizationId } },
      include: { role: true },
    });

    if (!targetMembership) {
      throw new NotFoundException('MEMBER_NOT_FOUND');
    }

    if (targetMembership.role.name === 'ADMIN') {
      const adminCount = await this.countAdmins(organizationId);
      if (adminCount <= 1) {
        throw new ConflictException('CANNOT_REMOVE_LAST_ADMIN');
      }
    }

    await this.prisma.membership.delete({ where: { id: targetMembership.id } });
  }
}
