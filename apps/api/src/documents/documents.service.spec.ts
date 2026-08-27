import {
  BadRequestException,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProcessingQueueService } from '../processing/processing-queue.service';
import { FileStorage } from '../storage/file-storage.interface';
import { DocumentsService } from './documents.service';

describe('DocumentsService', () => {
  let service: DocumentsService;
  let prisma: {
    document: {
      create: jest.Mock;
      findMany: jest.Mock;
      findFirst: jest.Mock;
      delete: jest.Mock;
    };
  };
  let storage: jest.Mocked<FileStorage>;
  let processingQueue: jest.Mocked<Pick<ProcessingQueueService, 'enqueueDocumentProcessing'>>;

  const configService = {
    get: (key: string) => (key === 'MAX_FILE_SIZE_MB' ? '1' : undefined),
  } as unknown as ConfigService;

  const pdfFile = {
    originalname: 'report.pdf',
    mimetype: 'application/pdf',
    size: 1024,
    buffer: Buffer.from('%PDF-1.4 fake pdf body'),
  };

  beforeEach(() => {
    prisma = {
      document: {
        create: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn(),
        delete: jest.fn(),
      },
    };
    storage = {
      upload: jest.fn().mockResolvedValue(undefined),
      get: jest.fn(),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    processingQueue = { enqueueDocumentProcessing: jest.fn().mockResolvedValue(undefined) };
    service = new DocumentsService(
      prisma as never,
      configService,
      storage,
      processingQueue as never,
    );
  });

  describe('uploadDocument', () => {
    it('rejects when no file is provided', async () => {
      await expect(service.uploadDocument('org-1', 'user-1', undefined)).rejects.toThrow(
        BadRequestException,
      );
      expect(storage.upload).not.toHaveBeenCalled();
    });

    it('rejects a file exceeding the configured size limit', async () => {
      await expect(
        service.uploadDocument('org-1', 'user-1', { ...pdfFile, size: 2 * 1024 * 1024 }),
      ).rejects.toThrow(PayloadTooLargeException);
      expect(storage.upload).not.toHaveBeenCalled();
    });

    it('rejects an unsupported file type before touching storage or the database', async () => {
      await expect(
        service.uploadDocument('org-1', 'user-1', {
          originalname: 'malware.exe',
          mimetype: 'application/octet-stream',
          size: 10,
          buffer: Buffer.from([0x4d, 0x5a]),
        }),
      ).rejects.toThrow(UnsupportedMediaTypeException);
      expect(storage.upload).not.toHaveBeenCalled();
      expect(prisma.document.create).not.toHaveBeenCalled();
    });

    it('stores the file then creates the document scoped to the organization and uploader', async () => {
      prisma.document.create.mockImplementation(({ data }) => Promise.resolve(data));

      const result = await service.uploadDocument('org-1', 'user-1', pdfFile);

      expect(storage.upload).toHaveBeenCalledWith(
        expect.objectContaining({ key: expect.stringContaining('org-1/') }),
      );
      expect(prisma.document.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: 'org-1',
            uploadedById: 'user-1',
            originalFilename: 'report.pdf',
            mimeType: 'application/pdf',
          }),
        }),
      );
      expect(result.organizationId).toBe('org-1');
      expect(processingQueue.enqueueDocumentProcessing).toHaveBeenCalledWith({
        documentId: result.id,
        organizationId: 'org-1',
      });
    });

    it('does not enqueue a processing job when the database insert fails', async () => {
      prisma.document.create.mockRejectedValue(new Error('db down'));

      await expect(service.uploadDocument('org-1', 'user-1', pdfFile)).rejects.toThrow();

      expect(processingQueue.enqueueDocumentProcessing).not.toHaveBeenCalled();
    });

    it('deletes the uploaded file if the database insert fails, avoiding an orphaned file', async () => {
      prisma.document.create.mockRejectedValue(new Error('db down'));

      await expect(service.uploadDocument('org-1', 'user-1', pdfFile)).rejects.toThrow();

      expect(storage.upload).toHaveBeenCalledTimes(1);
      expect(storage.delete).toHaveBeenCalledTimes(1);
    });
  });

  describe('tenant-scoped reads/deletes', () => {
    it('getDocument only looks up by organizationId + documentId together', async () => {
      prisma.document.findFirst.mockResolvedValue(null);

      await expect(service.getDocument('org-a', 'doc-1')).rejects.toThrow(NotFoundException);
      expect(prisma.document.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'doc-1', organizationId: 'org-a' } }),
      );
    });

    it('deleteDocument 404s when the document does not belong to the organization', async () => {
      prisma.document.findFirst.mockResolvedValue(null);

      await expect(service.deleteDocument('org-b', 'doc-owned-by-org-a')).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.document.delete).not.toHaveBeenCalled();
    });

    it('deleteDocument removes both the database record and the stored file', async () => {
      prisma.document.findFirst.mockResolvedValue({
        id: 'doc-1',
        organizationId: 'org-a',
        storageKey: 'org-a/doc-1/content.pdf',
      });

      await service.deleteDocument('org-a', 'doc-1');

      expect(prisma.document.delete).toHaveBeenCalledWith({ where: { id: 'doc-1' } });
      expect(storage.delete).toHaveBeenCalledWith('org-a/doc-1/content.pdf');
    });
  });
});
