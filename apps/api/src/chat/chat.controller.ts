import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SafeUser } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentMembership } from '../common/decorators/current-membership.decorator';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { PermissionKey } from '../common/permissions';
import { MembershipContext } from '../common/membership-context';
import { ChatService } from './chat.service';
import { CreateConversationDto } from './dto/create-conversation.dto';
import { SendMessageDto } from './dto/send-message.dto';

@Controller('organizations/:organizationId')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  /** Convenience one-shot endpoint: creates a new conversation and answers the first message. */
  @Post('chat')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.ConversationCreate)
  chat(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() user: SafeUser,
    @CurrentMembership() membership: MembershipContext,
    @Body() dto: SendMessageDto,
  ) {
    return this.chatService.sendMessage(organizationId, user.id, dto.message, membership.permissions);
  }

  @Post('conversations')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.ConversationCreate)
  createConversation(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreateConversationDto,
  ) {
    return this.chatService.createConversation(organizationId, user.id, dto.title);
  }

  @Get('conversations')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.ConversationRead)
  listConversations(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @CurrentUser() user: SafeUser,
  ) {
    return this.chatService.listConversations(organizationId, user.id);
  }

  @Get('conversations/:conversationId')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.ConversationRead)
  getConversation(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
    @CurrentUser() user: SafeUser,
  ) {
    return this.chatService.getConversation(organizationId, user.id, conversationId);
  }

  @Post('conversations/:conversationId/messages')
  @UseGuards(OrganizationMembershipGuard, PermissionsGuard)
  @RequirePermissions(PermissionKey.ConversationCreate)
  sendMessage(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('conversationId', ParseUUIDPipe) conversationId: string,
    @CurrentUser() user: SafeUser,
    @CurrentMembership() membership: MembershipContext,
    @Body() dto: SendMessageDto,
  ) {
    return this.chatService.sendMessage(
      organizationId,
      user.id,
      dto.message,
      membership.permissions,
      conversationId,
    );
  }
}
