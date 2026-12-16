import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ChatSource } from './agent.types';
import { ContextEntry } from './context-builder';

/** Attaches safe, user-facing filenames to context entries for the sources array — no storage paths, no internal metadata. */
@Injectable()
export class SourceMapperService {
  constructor(private readonly prisma: PrismaService) {}

  async mapToSources(entries: ContextEntry[]): Promise<ChatSource[]> {
    const documentIds = [...new Set(entries.map((entry) => entry.documentId))];
    const documents = await this.prisma.document.findMany({
      where: { id: { in: documentIds } },
      select: { id: true, originalFilename: true },
    });
    const filenameById = new Map(documents.map((doc) => [doc.id, doc.originalFilename]));

    return entries.map((entry) => ({
      sourceId: entry.sourceId,
      documentId: entry.documentId,
      chunkId: entry.chunkId,
      chunkIndex: entry.chunkIndex,
      filename: filenameById.get(entry.documentId) ?? 'unknown',
      score: Math.round(entry.similarity * 1000) / 1000,
    }));
  }
}
