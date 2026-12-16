import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { NotificationsModule } from '../notifications/notifications.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { WorkflowQueueModule } from '../workflows/workflow-queue.module';
import { ApprovalsController } from './approvals.controller';
import { ApprovalsService } from './approvals.service';

/**
 * HTTP-side approvals module (Phase 11). Reuses WorkflowQueueModule to
 * enqueue the resume job on the existing Phase 10 BullMQ queue — no new
 * queue is created. The pause side (creating ApprovalRequest rows) lives in
 * WorkflowExecutorService (workers-processing module) since it runs inside
 * the worker process, not the HTTP API.
 */
@Module({
  imports: [AuthModule, WorkflowQueueModule, NotificationsModule, RealtimeModule],
  controllers: [ApprovalsController],
  providers: [ApprovalsService, OrganizationMembershipGuard, PermissionsGuard],
})
export class ApprovalsModule {}
