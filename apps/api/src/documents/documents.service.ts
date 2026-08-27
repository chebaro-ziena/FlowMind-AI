import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ProcessingQueueService } from '../processing/processing-queue.service';
import { FILE_STORAGE, FileStorage } from '../storage/file-storage.interface';
import { detectSupportedFileType } from './supported-file-type';

const DOCUMENT_SELECT = {
  id: true,
  organizationId: true,
  uploadedById: true,
  originalFilename: true,
  mimeType: true,
  fileSize: true,
  status: true,
  processedAt: true,
  processingError: true,
  createdAt: true,
  updatedAt: true,
  uploadedBy: { select: { id: true, email: true, name: true } },
} as const;

type UploadedFile = { originalname: string; mimetype: string; size: number; buffer: Buffer };

@Injectable()
export class DocumentsService {
  private readonly maxFileSizeBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(FILE_STORAGE) private readonly fileStorage: FileStorage,
    private readonly processingQueue: ProcessingQueueService,
  ) {
    const maxFileSizeMb = Number(this.configService.get('MAX_FILE_SIZE_MB') ?? 20);
    this.maxFileSizeBytes = maxFileSizeMb * 1024 * 1024;
  }

  async uploadDocument(organizationId: string, uploadedById: string, file?: UploadedFile) {
    if (!file) {
      throw new BadRequestException('FILE_REQUIRED');
    }
    if (file.size > this.maxFileSizeBytes) {
      throw new PayloadTooLargeException('FILE_TOO_LARGE');
    }

    const detected = detectSupportedFileType(file);
    const documentId = randomUUID();
    const storageKey = `${organizationId}/${documentId}/content${detected.extension}`;

    try {
      await this.fileStorage.upload({ key: storageKey, buffer: file.buffer });
    } catch {
      throw new InternalServerErrorException('STORAGE_UPLOAD_FAILED');
    }

    let document;
    try {
      document = await this.prisma.document.create({
        data: {
          id: documentId,
          organizationId,
          uploadedById,
          originalFilename: file.originalname,
          mimeType: detected.mimeType,
          fileSize: file.size,
          storageKey,
          status: 'UPLOADED',
        },
        select: DOCUMENT_SELECT,
      });
    } catch {
      await this.fileStorage.delete(storageKey).catch(() => undefined);
      throw new InternalServerErrorException('DOCUMENT_CREATE_FAILED');
    }

    // Enqueue processing asynchronously; the upload request does not wait on it.
    await this.processingQueue.enqueueDocumentProcessing({ documentId: document.id, organizationId });

    return document;
  }

  async listDocuments(organizationId: string) {
    return this.prisma.document.findMany({
      where: { organizationId },
      select: DOCUMENT_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Tenant isolation: always scope by organizationId + documentId together, never documentId alone. */
  async getDocument(organizationId: string, documentId: string) {
    const document = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId },
      select: DOCUMENT_SELECT,
    });
    if (!document) {
      throw new NotFoundException('DOCUMENT_NOT_FOUND');
    }
    return document;
  }

  async downloadDocument(organizationId: string, documentId: string) {
    const document = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId },
    });
    if (!document) {
      throw new NotFoundException('DOCUMENT_NOT_FOUND');
    }

    try {
      const buffer = await this.fileStorage.get(document.storageKey);
      return { document, buffer };
    } catch {
      throw new InternalServerErrorException('STORAGE_READ_FAILED');
    }
  }

  async deleteDocument(organizationId: string, documentId: string) {
    const document = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId },
    });
    if (!document) {
      throw new NotFoundException('DOCUMENT_NOT_FOUND');
    }

    await this.prisma.document.delete({ where: { id: document.id } });
    await this.fileStorage.delete(document.storageKey).catch(() => undefined);
  }
}
