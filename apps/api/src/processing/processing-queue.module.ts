import { Module } from '@nestjs/common';
import { ProcessingQueueService } from './processing-queue.service';

/** Producer-only module, imported by DocumentsModule to enqueue jobs. */
@Module({
  providers: [ProcessingQueueService],
  exports: [ProcessingQueueService],
})
export class ProcessingQueueModule {}
