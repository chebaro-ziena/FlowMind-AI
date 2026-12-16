import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationMembershipGuard } from '../common/guards/organization-membership.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { ConditionEvaluator } from './condition-evaluator';
import { WorkflowDefinitionValidator } from './workflow-definition-validator';
import { WorkflowQueueModule } from './workflow-queue.module';
import { WorkflowsController } from './workflows.controller';
import { WorkflowsService } from './workflows.service';

/**
 * HTTP-side workflow module: CRUD, activation, and manual-execution
 * triggering. Only needs AgentModule for ToolRegistry (definition
 * validation checks tool names exist) and WorkflowQueueModule to enqueue
 * jobs — the actual execution engine (WorkflowExecutorService) runs in the
 * standalone worker process only, see workflows-processing.module.ts.
 */
@Module({
  imports: [AuthModule, AgentModule, WorkflowQueueModule],
  controllers: [WorkflowsController],
  providers: [
    WorkflowsService,
    WorkflowDefinitionValidator,
    ConditionEvaluator,
    OrganizationMembershipGuard,
    PermissionsGuard,
  ],
})
export class WorkflowsModule {}
