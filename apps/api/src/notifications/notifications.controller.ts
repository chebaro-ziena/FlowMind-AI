import { Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentMembership } from '../common/decorators/current-membership.decorator';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { MembershipContext } from '../common/membership-context';
import { ListNotificationsDto } from './dto/list-notifications.dto';
import { NotificationsService } from './notifications.service';

/**
 * No PermissionsGuard/@RequirePermissions here — every route only ever
 * reads/mutates the authenticated user's own notifications within the
 * membership-verified org, so organization membership (via
 * OrganizationMembershipGuard) is the only authorization needed, and userId
 * always comes from the JWT-derived membership, never a client-supplied field.
 */
@Controller('organizations/:organizationId/notifications')
@UseGuards(JwtAuthGuard, OrganizationMembershipGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  list(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentMembership() membership: MembershipContext,
    @Query() filters: ListNotificationsDto,
  ) {
    return this.notificationsService.list(organizationId, membership.userId, filters);
  }

  @Get('unread-count')
  unreadCount(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentMembership() membership: MembershipContext,
  ) {
    return this.notificationsService.unreadCount(organizationId, membership.userId);
  }

  @Post(':notificationId/read')
  markRead(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
    @CurrentMembership() membership: MembershipContext,
  ) {
    return this.notificationsService.markRead(organizationId, membership.userId, notificationId);
  }

  @Post('read-all')
  markAllRead(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentMembership() membership: MembershipContext,
  ) {
    return this.notificationsService.markAllRead(organizationId, membership.userId);
  }
}
