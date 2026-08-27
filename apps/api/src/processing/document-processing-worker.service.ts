import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Worker } from 'bullmq';
import { createRedisConnection } from './redis-connection';
import { DOCUMENT_PROCESSING_QUEUE, DocumentProcessingJobPayload } from './processing.constants';
import { DocumentProcessorService } from './document-processor.service';

/**
 * Consumer side: a long-running BullMQ Worker bound to DocumentProcessorService.
 * Started explicitly by the standalone worker process (src/worker.ts), never
 * by the HTTP API process.
 */
@Injectable()
export class DocumentProcessingWorkerService implements OnApplicationShutdown {
  private readonly logger = new Logger(DocumentProcessingWorkerService.name);
  private worker?: Worker<DocumentProcessingJobPayload>;

  constructor(
    private readonly configService: ConfigService,
    private readonly documentProcessor: DocumentProcessorService,
  ) {}

  start(): void {
    this.worker = new Worker<DocumentProcessingJobPayload>(
      DOCUMENT_PROCESSING_QUEUE,
      (job: Job<DocumentProcessingJobPayload>) => this.documentProcessor.processDocument(job.data),
      { connection: createRedisConnection(this.configService), concurrency: 5 },
    );

    this.worker.on('completed', (job) => {
      this.logger.log(`Processed document ${job.data.documentId}`);
    });
    this.worker.on('failed', (job, error) => {
      this.logger.error(`Failed processing document ${job?.data.documentId}: ${error.message}`);
    });

    this.logger.log('Document processing worker started');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}
