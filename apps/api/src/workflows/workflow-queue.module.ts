import { Module } from '@nestjs/common';
import { WorkflowQueueService } from './workflow-queue.service';

/** Producer-only module, imported by WorkflowsModule to enqueue execution jobs. */
@Module({
  providers: [WorkflowQueueService],
  exports: [WorkflowQueueService],
})
export class WorkflowQueueModule {}
