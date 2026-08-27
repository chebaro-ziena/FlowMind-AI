import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmbeddingWrite, VectorSearchParams, VectorSearchResult } from './vector.types';

interface VectorSearchRow {
  documentId: string;
  chunkId: string;
  chunkIndex: number;
  content: string;
  distance: number;
}

function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}

/**
 * The only place in the app that touches pgvector directly. DocumentChunk's
 * `embedding` column is an Unsupported Prisma type, so both writing and
 * querying it require raw SQL — kept isolated here rather than scattered
 * through DocumentProcessorService/VectorSearchService.
 */
@Injectable()
export class VectorRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One UPDATE per chunk, returned as Prisma.PrismaPromise so the caller can
   * splice them into the same $transaction as the chunk insert + status
   * update — a retry never leaves chunks without embeddings or vice versa.
   */
  embeddingUpdateStatements(writes: EmbeddingWrite[]): Prisma.PrismaPromise<number>[] {
    return writes.map(
      (write) => this.prisma.$executeRaw`
        UPDATE "DocumentChunk"
        SET "embedding" = ${toVectorLiteral(write.embedding)}::vector,
            "embeddingModel" = ${write.model}
        WHERE id = ${write.chunkId}
      `,
    );
  }

  /**
   * Tenant-scoped cosine-similarity search. The organization filter is part
   * of this query (joined against Document.organizationId), never applied
   * after the fact — a result can never belong to another tenant. Only
   * READY documents with a generated embedding are eligible.
   */
  async search(params: VectorSearchParams): Promise<VectorSearchResult[]> {
    const { organizationId, queryEmbedding, topK, minSimilarity } = params;
    const vectorLiteral = toVectorLiteral(queryEmbedding);
    const threshold = minSimilarity ?? 0;

    const rows = await this.prisma.$queryRaw<VectorSearchRow[]>`
      SELECT
        dc."documentId" AS "documentId",
        dc.id AS "chunkId",
        dc."chunkIndex" AS "chunkIndex",
        dc.content AS content,
        dc.embedding <=> ${vectorLiteral}::vector AS distance
      FROM "DocumentChunk" dc
      INNER JOIN "Document" d ON d.id = dc."documentId"
      WHERE d."organizationId" = ${organizationId}
        AND d.status = 'READY'
        AND dc.embedding IS NOT NULL
        AND 1 - (dc.embedding <=> ${vectorLiteral}::vector) >= ${threshold}
      ORDER BY dc.embedding <=> ${vectorLiteral}::vector ASC
      LIMIT ${topK}
    `;

    return rows.map((row) => ({
      documentId: row.documentId,
      chunkId: row.chunkId,
      chunkIndex: row.chunkIndex,
      content: row.content,
      similarity: 1 - row.distance,
    }));
  }
}
