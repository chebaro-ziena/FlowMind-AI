import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Worker } from 'bullmq';
import { createRedisConnection } from '../processing/redis-connection';
import { WORKFLOW_EXECUTION_QUEUE, WorkflowExecutionJobPayload } from './workflow-queue.constants';
import { WorkflowExecutorService } from './workflow-executor.service';

/**
 * Consumer side: a long-running BullMQ Worker bound to
 * WorkflowExecutorService, mirroring DocumentProcessingWorkerService.
 * Started explicitly by the standalone worker process (src/worker.ts),
 * never by the HTTP API process.
 */
@Injectable()
export class WorkflowExecutionWorkerService implements OnApplicationShutdown {
  private readonly logger = new Logger(WorkflowExecutionWorkerService.name);
  private worker?: Worker<WorkflowExecutionJobPayload>;

  constructor(
    private readonly configService: ConfigService,
    private readonly workflowExecutor: WorkflowExecutorService,
  ) {}

  start(): void {
    this.worker = new Worker<WorkflowExecutionJobPayload>(
      WORKFLOW_EXECUTION_QUEUE,
      (job: Job<WorkflowExecutionJobPayload>) => this.workflowExecutor.executeWorkflow(job.data),
      { connection: createRedisConnection(this.configService), concurrency: 5 },
    );

    this.worker.on('completed', (job) => {
      this.logger.log(`Executed workflow execution ${job.data.executionId}`);
    });
    this.worker.on('failed', (job, error) => {
      this.logger.error(`Failed workflow execution ${job?.data.executionId}: ${error.message}`);
    });

    this.logger.log('Workflow execution worker started');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}
