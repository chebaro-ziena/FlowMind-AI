import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentMembership } from '../common/decorators/current-membership.decorator';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { MembershipContext } from '../common/membership-context';
import { PermissionKey } from '../common/permissions';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApprovalsService } from './approvals.service';
import { ListApprovalsDto } from './dto/list-approvals.dto';
import { ResolveApprovalDto } from './dto/resolve-approval.dto';

@Controller('organizations/:organizationId/approvals')
@UseGuards(JwtAuthGuard, OrganizationMembershipGuard, PermissionsGuard)
export class ApprovalsController {
  constructor(private readonly approvalsService: ApprovalsService) {}

  @Get()
  @RequirePermissions(PermissionKey.ApprovalRead)
  list(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query() filters: ListApprovalsDto,
  ) {
    return this.approvalsService.listApprovals(organizationId, filters);
  }

  @Get(':approvalId')
  @RequirePermissions(PermissionKey.ApprovalRead)
  getOne(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
  ) {
    return this.approvalsService.getApproval(organizationId, approvalId);
  }

  @Post(':approvalId/approve')
  @RequirePermissions(PermissionKey.ApprovalApprove)
  approve(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
    @CurrentMembership() membership: MembershipContext,
    @Body() dto: ResolveApprovalDto,
  ) {
    return this.approvalsService.resolveApproval(organizationId, approvalId, membership, 'APPROVED', dto.comment);
  }

  @Post(':approvalId/reject')
  @RequirePermissions(PermissionKey.ApprovalReject)
  reject(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
    @CurrentMembership() membership: MembershipContext,
    @Body() dto: ResolveApprovalDto,
  ) {
    return this.approvalsService.resolveApproval(organizationId, approvalId, membership, 'REJECTED', dto.comment);
  }
}
