export interface ChunkOptions {
  chunkSize: number;
  chunkOverlap: number;
}

/**
 * Deterministic, order-preserving character-based chunking with overlap.
 * Provider-independent — no tokenizer or LLM-specific assumptions; Phase 7
 * decides how chunks map to embeddings.
 */
export function chunkText(text: string, options: ChunkOptions): string[] {
  const { chunkSize, chunkOverlap } = options;
  if (chunkSize <= 0) {
    throw new Error('INVALID_CHUNK_SIZE');
  }
  if (chunkOverlap < 0 || chunkOverlap >= chunkSize) {
    throw new Error('INVALID_CHUNK_OVERLAP');
  }

  const trimmed = text.trim();
  if (!trimmed) {
    return [];
  }

  const chunks: string[] = [];
  const step = chunkSize - chunkOverlap;
  let start = 0;

  while (start < trimmed.length) {
    const end = Math.min(start + chunkSize, trimmed.length);
    const chunk = trimmed.slice(start, end).trim();
    if (chunk.length > 0) {
      chunks.push(chunk);
    }
    if (end === trimmed.length) {
      break;
    }
    start += step;
  }

  return chunks;
}
