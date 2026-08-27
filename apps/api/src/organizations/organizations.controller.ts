import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SafeUser } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { PermissionKey } from '../common/permissions';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { UpdateMemberRoleDto } from './dto/update-member-role.dto';
import { OrganizationsService } from './organizations.service';

@Controller('organizations')
@UseGuards(JwtAuthGuard)
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Post()
  create(@CurrentUser() user: SafeUser, @Body() dto: CreateOrganizationDto) {
    return this.organizationsService.createOrganization(user.id, dto);
  }

  @Get()
  list(@CurrentUser() user: SafeUser) {
    return this.organizationsService.listOrganizationsForUser(user.id);
  }

  @Get(':organizationId')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.OrganizationRead)
  getOne(@Param('organizationId', ParseUUIDPipe) organizationId: string) {
    return this.organizationsService.getOrganization(organizationId);
  }

  @Get(':organizationId/members')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.MembershipRead)
  listMembers(@Param('organizationId', ParseUUIDPipe) organizationId: string) {
    return this.organizationsService.listMembers(organizationId);
  }

  @Patch(':organizationId/members/:userId/role')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.MembershipUpdate)
  updateMemberRole(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    return this.organizationsService.updateMemberRole(
      organizationId,
      userId,
      dto.role,
    );
  }

  @Delete(':organizationId/members/:userId')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.MembershipDelete)
  removeMember(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.organizationsService.removeMember(organizationId, userId);
  }
}
