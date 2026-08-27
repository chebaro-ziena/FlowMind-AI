import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { createRedisConnection } from './redis-connection';
import { DOCUMENT_PROCESSING_QUEUE, DocumentProcessingJobPayload } from './processing.constants';

/**
 * Producer side of document processing: enqueues a small job payload
 * (documentId + organizationId) and returns immediately. The database and
 * file storage remain the source of truth — nothing document-shaped is put
 * on the queue itself.
 */
@Injectable()
export class ProcessingQueueService implements OnModuleDestroy {
  private readonly queue: Queue<DocumentProcessingJobPayload>;
  private readonly maxAttempts: number;

  constructor(private readonly configService: ConfigService) {
    this.maxAttempts = Number(
      this.configService.get('DOCUMENT_PROCESSING_MAX_ATTEMPTS') ?? 3,
    );
    this.queue = new Queue<DocumentProcessingJobPayload>(DOCUMENT_PROCESSING_QUEUE, {
      connection: createRedisConnection(this.configService),
    });
  }

  async enqueueDocumentProcessing(payload: DocumentProcessingJobPayload): Promise<void> {
    await this.queue.add('process', payload, {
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
