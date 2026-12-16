import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { createRedisConnection } from '../processing/redis-connection';
import { WORKFLOW_EXECUTION_QUEUE, WorkflowExecutionJobPayload } from './workflow-queue.constants';

/**
 * Producer side of workflow execution, mirroring ProcessingQueueService:
 * enqueues a small job payload and returns immediately. The database is the
 * source of truth for execution/step state — nothing workflow-shaped rides
 * on the queue itself.
 */
@Injectable()
export class WorkflowQueueService implements OnModuleDestroy {
  private readonly queue: Queue<WorkflowExecutionJobPayload>;
  private readonly maxAttempts: number;

  constructor(configService: ConfigService) {
    this.maxAttempts = Number(configService.get('WORKFLOW_MAX_STEP_ATTEMPTS') ?? 3);
    this.queue = new Queue<WorkflowExecutionJobPayload>(WORKFLOW_EXECUTION_QUEUE, {
      connection: createRedisConnection(configService),
    });
  }

  async enqueueExecution(payload: WorkflowExecutionJobPayload): Promise<void> {
    await this.queue.add('execute', payload, {
      attempts: this.maxAttempts,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: true,
      removeOnFail: false,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}
