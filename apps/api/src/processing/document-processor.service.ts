import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EmbeddingService } from '../embeddings/embedding.service';
import { EmbeddingProviderError } from '../embeddings/embedding-errors';
import { VectorRepository } from '../vector/vector.repository';
import { FILE_STORAGE, FileStorage } from '../storage/file-storage.interface';
import { ExtractorFactory } from './extractors/extractor-factory';
import { DocumentProcessingJobPayload } from './processing.constants';
import { PermanentProcessingError } from './processing-errors';
import { cleanText } from './text-cleaner';
import { chunkText } from './text-chunker';

/**
 * The full UPLOADED -> PROCESSING -> READY/FAILED pipeline. Framework for
 * how it's invoked (BullMQ worker, tests) lives elsewhere; this class only
 * knows Prisma + FileStorage + extraction/cleaning/chunking.
 */
@Injectable()
export class DocumentProcessorService {
  private readonly logger = new Logger(DocumentProcessorService.name);
  private readonly chunkSize: number;
  private readonly chunkOverlap: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(FILE_STORAGE) private readonly fileStorage: FileStorage,
    private readonly extractorFactory: ExtractorFactory,
    private readonly embeddingService: EmbeddingService,
    private readonly vectorRepository: VectorRepository,
  ) {
    this.chunkSize = Number(this.configService.get('DOCUMENT_CHUNK_SIZE') ?? 1000);
    this.chunkOverlap = Number(this.configService.get('DOCUMENT_CHUNK_OVERLAP') ?? 150);
  }

  async processDocument(payload: DocumentProcessingJobPayload): Promise<void> {
    const { documentId, organizationId } = payload;

    // Tenant isolation: the job payload is never trusted beyond a lookup key;
    // a document is only ever loaded scoped to BOTH ids together.
    const document = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId },
    });
    if (!document) {
      this.logger.warn(`Skipping job for unknown document ${documentId} in org ${organizationId}`);
      return;
    }

    if (document.status === 'READY') {
      // Idempotency: a duplicate/retried job for an already-completed document is a no-op.
      return;
    }

    await this.prisma.document.update({
      where: { id: document.id },
      data: {
        status: 'PROCESSING',
        processingStartedAt: new Date(),
        processingAttempts: { increment: 1 },
        processingError: null,
      },
    });

    let buffer: Buffer;
    try {
      buffer = await this.fileStorage.get(document.storageKey);
    } catch (error) {
      await this.markFailed(document.id, 'STORAGE_READ_FAILED');
      throw error; // transient (storage unavailable) — let the queue retry
    }

    try {
      const extractor = this.extractorFactory.forMimeType(document.mimeType);
      if (!extractor) {
        throw new PermanentProcessingError('UNSUPPORTED_MIME_TYPE');
      }

      let rawText: string;
      try {
        rawText = await extractor.extract(buffer);
      } catch (error) {
        // A corrupt/unreadable file won't extract successfully on retry either.
        throw new PermanentProcessingError((error as Error).message);
      }

      const cleaned = cleanText(rawText);
      if (!cleaned) {
        throw new PermanentProcessingError('NO_EXTRACTABLE_TEXT');
      }

      const chunks = chunkText(cleaned, {
        chunkSize: this.chunkSize,
        chunkOverlap: this.chunkOverlap,
      });
      if (chunks.length === 0) {
        throw new PermanentProcessingError('NO_EXTRACTABLE_TEXT');
      }

      // Pre-assign chunk ids so embeddings (generated before any DB write)
      // can be zipped back to the row they belong to.
      const chunkIds = chunks.map(() => randomUUID());

      let embeddings: number[][];
      try {
        embeddings = await this.embeddingService.generateEmbeddings(chunks);
      } catch (error) {
        if (error instanceof EmbeddingProviderError && !error.retryable) {
          throw new PermanentProcessingError(error.message);
        }
        throw error; // transient — let the queue retry
      }

      // Replace any chunks from a prior attempt, insert the new ones with
      // their embeddings, and mark READY — all in one transaction, so a
      // document is never READY with missing/partial embeddings.
      await this.prisma.$transaction([
        this.prisma.documentChunk.deleteMany({ where: { documentId: document.id } }),
        this.prisma.documentChunk.createMany({
          data: chunks.map((content, index) => ({
            id: chunkIds[index],
            documentId: document.id,
            content,
            chunkIndex: index,
          })),
        }),
        ...this.vectorRepository.embeddingUpdateStatements(
          chunkIds.map((chunkId, index) => ({
            chunkId,
            embedding: embeddings[index],
            model: this.embeddingService.model,
          })),
        ),
        this.prisma.document.update({
          where: { id: document.id },
          data: { status: 'READY', processedAt: new Date(), processingError: null },
        }),
      ]);
    } catch (error) {
      const isPermanent = error instanceof PermanentProcessingError;
      const message = isPermanent ? error.message : 'PROCESSING_FAILED';
      this.logger.error(`Document ${document.id} processing failed: ${(error as Error).message}`);
      await this.markFailed(document.id, message);

      if (!isPermanent) {
        throw error; // transient — let the queue retry
      }
    }
  }

  private async markFailed(documentId: string, message: string): Promise<void> {
    await this.prisma.document.update({
      where: { id: documentId },
      data: { status: 'FAILED', processingError: message },
    });
  }
}
