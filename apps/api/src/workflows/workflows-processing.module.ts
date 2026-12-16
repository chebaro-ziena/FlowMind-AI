import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module';
import { LlmModule } from '../llm/llm.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { ConditionEvaluator } from './condition-evaluator';
import { WorkflowExecutionWorkerService } from './workflow-execution-worker.service';
import { WorkflowExecutorService } from './workflow-executor.service';

/**
 * Full workflow-execution stack (engine + BullMQ worker runner). Imported
 * only by the standalone worker process, mirroring ProcessingModule — the
 * HTTP API only needs WorkflowQueueModule (via WorkflowsModule) to enqueue
 * jobs. NotificationsModule/RealtimeModule are safe here since they only
 * publish to Redis (RealtimePublisherService) — the subscribing WebSocket
 * gateway is never imported into the worker process.
 */
@Module({
  imports: [AgentModule, LlmModule, NotificationsModule, RealtimeModule],
  providers: [ConditionEvaluator, WorkflowExecutorService, WorkflowExecutionWorkerService],
  exports: [WorkflowExecutorService, WorkflowExecutionWorkerService],
})
export class WorkflowsProcessingModule {}
