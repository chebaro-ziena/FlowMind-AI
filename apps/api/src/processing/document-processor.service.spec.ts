import { ConfigService } from '@nestjs/config';
import { DocumentProcessorService } from './document-processor.service';
import { ExtractorFactory } from './extractors/extractor-factory';
import { FileStorage } from '../storage/file-storage.interface';
import { EmbeddingProviderError } from '../embeddings/embedding-errors';

describe('DocumentProcessorService', () => {
  let service: DocumentProcessorService;
  let prisma: {
    document: { findFirst: jest.Mock; update: jest.Mock };
    documentChunk: { deleteMany: jest.Mock; createMany: jest.Mock };
    $transaction: jest.Mock;
  };
  let fileStorage: jest.Mocked<FileStorage>;
  let extractorFactory: jest.Mocked<Pick<ExtractorFactory, 'forMimeType'>>;
  let extractor: { extract: jest.Mock };
  let embeddingService: { generateEmbeddings: jest.Mock; model: string };
  let vectorRepository: { embeddingUpdateStatements: jest.Mock };

  const configService = {
    get: (key: string) => {
      if (key === 'DOCUMENT_CHUNK_SIZE') return '20';
      if (key === 'DOCUMENT_CHUNK_OVERLAP') return '5';
      return undefined;
    },
  } as unknown as ConfigService;

  const baseDocument = {
    id: 'doc-1',
    organizationId: 'org-a',
    storageKey: 'org-a/doc-1/content.pdf',
    mimeType: 'application/pdf',
    status: 'UPLOADED',
  };

  beforeEach(() => {
    prisma = {
      document: { findFirst: jest.fn(), update: jest.fn().mockResolvedValue(undefined) },
      documentChunk: {
        deleteMany: jest.fn().mockResolvedValue(undefined),
        createMany: jest.fn().mockResolvedValue(undefined),
      },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    fileStorage = { upload: jest.fn(), get: jest.fn(), delete: jest.fn() };
    extractor = { extract: jest.fn() };
    extractorFactory = { forMimeType: jest.fn().mockReturnValue(extractor) };
    embeddingService = {
      generateEmbeddings: jest.fn((texts: string[]) => Promise.resolve(texts.map(() => [0.1, 0.2, 0.3]))),
      model: 'fake-embedding-model',
    };
    vectorRepository = {
      embeddingUpdateStatements: jest.fn((writes: unknown[]) => writes.map(() => Promise.resolve(1))),
    };

    service = new DocumentProcessorService(
      prisma as never,
      configService,
      fileStorage,
      extractorFactory as never,
      embeddingService as never,
      vectorRepository as never,
    );
  });

  it('runs UPLOADED -> PROCESSING -> READY on a successful extraction', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument });
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));
    extractor.extract.mockResolvedValue('Some meaningful extracted text content here.');

    await service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' });

    expect(prisma.document.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'doc-1' },
      data: expect.objectContaining({ status: 'PROCESSING' }),
    });
    expect(prisma.documentChunk.deleteMany).toHaveBeenCalledWith({
      where: { documentId: 'doc-1' },
    });
    expect(prisma.documentChunk.createMany).toHaveBeenCalled();
    expect(prisma.document.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'doc-1' },
      data: expect.objectContaining({ status: 'READY' }),
    });
  });

  it('creates chunks in order starting at index 0', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument });
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));
    extractor.extract.mockResolvedValue('a'.repeat(45));

    await service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' });

    const { data: chunks } = prisma.documentChunk.createMany.mock.calls[0][0];
    expect(chunks.map((c: { chunkIndex: number }) => c.chunkIndex)).toEqual([0, 1, 2]);
    expect(chunks.every((c: { documentId: string }) => c.documentId === 'doc-1')).toBe(true);
  });

  it('sets FAILED without retrying when the document has no extractable text', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument });
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));
    extractor.extract.mockResolvedValue('   \n\n  ');

    await expect(
      service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' }),
    ).resolves.toBeUndefined();

    expect(prisma.document.update).toHaveBeenLastCalledWith({
      where: { id: 'doc-1' },
      data: { status: 'FAILED', processingError: 'NO_EXTRACTABLE_TEXT' },
    });
    expect(prisma.documentChunk.createMany).not.toHaveBeenCalled();
  });

  it('sets FAILED without retrying when the extractor throws (corrupt file)', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument });
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));
    extractor.extract.mockRejectedValue(new Error('PDF_EXTRACTION_FAILED: bad structure'));

    await expect(
      service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' }),
    ).resolves.toBeUndefined();

    expect(prisma.document.update).toHaveBeenLastCalledWith({
      where: { id: 'doc-1' },
      data: { status: 'FAILED', processingError: expect.stringContaining('PDF_EXTRACTION_FAILED') },
    });
  });

  it('sets FAILED without retrying for an unsupported mime type', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument, mimeType: 'application/x-msdownload' });
    extractorFactory.forMimeType.mockReturnValue(undefined);
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));

    await expect(
      service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' }),
    ).resolves.toBeUndefined();

    expect(prisma.document.update).toHaveBeenLastCalledWith({
      where: { id: 'doc-1' },
      data: { status: 'FAILED', processingError: 'UNSUPPORTED_MIME_TYPE' },
    });
  });

  it('marks FAILED and rethrows (transient) when reading from storage fails', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument });
    fileStorage.get.mockRejectedValue(new Error('ENOENT'));

    await expect(
      service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' }),
    ).rejects.toThrow('ENOENT');

    expect(prisma.document.update).toHaveBeenLastCalledWith({
      where: { id: 'doc-1' },
      data: { status: 'FAILED', processingError: 'STORAGE_READ_FAILED' },
    });
  });

  it('is a no-op for a document that is already READY (idempotent retry)', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument, status: 'READY' });

    await service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' });

    expect(fileStorage.get).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
  });

  it('does not duplicate chunks when retried after a transient failure', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument, status: 'FAILED' });
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));
    extractor.extract.mockResolvedValue('Some meaningful extracted text content here.');

    await service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' });

    // deleteMany runs before createMany on every (re)attempt, so a retry can
    // never leave both the old and new chunk sets in the database.
    const deleteOrder = prisma.documentChunk.deleteMany.mock.invocationCallOrder[0];
    const createOrder = prisma.documentChunk.createMany.mock.invocationCallOrder[0];
    expect(deleteOrder).toBeLessThan(createOrder);
  });

  it('generates embeddings for the chunked text and persists them before marking READY', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument });
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));
    extractor.extract.mockResolvedValue('Some meaningful extracted text content here.');

    await service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' });

    expect(embeddingService.generateEmbeddings).toHaveBeenCalledWith(
      expect.arrayContaining([expect.any(String)]),
    );
    expect(vectorRepository.embeddingUpdateStatements).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ model: 'fake-embedding-model', embedding: [0.1, 0.2, 0.3] }),
      ]),
    );
  });

  it('sets FAILED without retrying when embedding generation fails permanently (e.g. bad API key)', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument });
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));
    extractor.extract.mockResolvedValue('Some meaningful extracted text content here.');
    embeddingService.generateEmbeddings.mockRejectedValue(
      new EmbeddingProviderError('EMBEDDING_PROVIDER_ERROR: 401', { retryable: false }),
    );

    await expect(
      service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' }),
    ).resolves.toBeUndefined();

    expect(prisma.document.update).toHaveBeenLastCalledWith({
      where: { id: 'doc-1' },
      data: { status: 'FAILED', processingError: expect.stringContaining('EMBEDDING_PROVIDER_ERROR') },
    });
    expect(prisma.documentChunk.createMany).not.toHaveBeenCalled();
  });

  it('marks FAILED and rethrows (transient) when embedding generation is rate-limited', async () => {
    prisma.document.findFirst.mockResolvedValue({ ...baseDocument });
    fileStorage.get.mockResolvedValue(Buffer.from('irrelevant'));
    extractor.extract.mockResolvedValue('Some meaningful extracted text content here.');
    embeddingService.generateEmbeddings.mockRejectedValue(
      new EmbeddingProviderError('EMBEDDING_PROVIDER_ERROR: 429', { retryable: true }),
    );

    await expect(
      service.processDocument({ documentId: 'doc-1', organizationId: 'org-a' }),
    ).rejects.toThrow('EMBEDDING_PROVIDER_ERROR');

    expect(prisma.document.update).toHaveBeenLastCalledWith({
      where: { id: 'doc-1' },
      data: { status: 'FAILED', processingError: 'PROCESSING_FAILED' },
    });
  });

  it('is a no-op when the document does not belong to the given organization (tenant isolation)', async () => {
    prisma.document.findFirst.mockResolvedValue(null);

    await service.processDocument({ documentId: 'doc-1', organizationId: 'org-b' });

    expect(prisma.document.findFirst).toHaveBeenCalledWith({
      where: { id: 'doc-1', organizationId: 'org-b' },
    });
    expect(fileStorage.get).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
  });
});
