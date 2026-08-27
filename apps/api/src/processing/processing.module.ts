import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { VectorModule } from '../vector/vector.module';
import { DocxExtractor } from './extractors/docx-extractor';
import { ExtractorFactory } from './extractors/extractor-factory';
import { PdfExtractor } from './extractors/pdf-extractor';
import { TxtExtractor } from './extractors/txt-extractor';
import { DocumentProcessingWorkerService } from './document-processing-worker.service';
import { DocumentProcessorService } from './document-processor.service';
import { ProcessingQueueModule } from './processing-queue.module';

/**
 * Full processing stack (extractors, cleaner/chunker orchestration, embedding
 * generation, the BullMQ worker runner). Imported only by the standalone
 * worker process — the HTTP API only needs ProcessingQueueModule to enqueue
 * jobs (and VectorModule separately, for the search endpoint).
 */
@Module({
  imports: [StorageModule, ProcessingQueueModule, VectorModule],
  providers: [
    PdfExtractor,
    DocxExtractor,
    TxtExtractor,
    ExtractorFactory,
    DocumentProcessorService,
    DocumentProcessingWorkerService,
  ],
  exports: [DocumentProcessorService, DocumentProcessingWorkerService],
})
export class ProcessingModule {}
