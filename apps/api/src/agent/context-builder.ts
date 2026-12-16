import { Injectable } from '@nestjs/common';
import { VectorSearchResult } from '../vector/vector.types';

export interface ContextEntry {
  sourceId: string; // "S1", "S2", ...
  documentId: string;
  chunkId: string;
  chunkIndex: number;
  content: string;
  similarity: number;
}

export interface ContextResult {
  entries: ContextEntry[];
}

/**
 * Selects retrieved chunks (already ranked by similarity, tenant-scoped, by
 * VectorSearchService) into a bounded context: whole chunks only, stopping
 * before the char budget is exceeded rather than truncating a chunk
 * mid-content. Assigns sequential source ids (S1, S2, ...) in the order
 * chunks are included, for the prompt/citation mapping.
 */
@Injectable()
export class ContextBuilder {
  build(chunks: VectorSearchResult[], maxContextChars: number): ContextResult {
    const entries: ContextEntry[] = [];
    let usedChars = 0;

    for (const chunk of chunks) {
      if (usedChars + chunk.content.length > maxContextChars && entries.length > 0) {
        break; // keep whatever fit; never cut a chunk in half
      }
      entries.push({
        sourceId: `S${entries.length + 1}`,
        documentId: chunk.documentId,
        chunkId: chunk.chunkId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        similarity: chunk.similarity,
      });
      usedChars += chunk.content.length;
    }

    return { entries };
  }
}
