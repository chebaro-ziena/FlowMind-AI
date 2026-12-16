import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { PromptBuilder } from './prompt-builder';

@Module({
  imports: [AuthModule, AgentModule],
  controllers: [ChatController],
  providers: [ChatService, PromptBuilder, OrganizationMembershipGuard, PermissionsGuard],
})
export class ChatModule {}
