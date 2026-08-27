export interface EmbeddingWrite {
  chunkId: string;
  embedding: number[];
  model: string;
}

export interface VectorSearchParams {
  organizationId: string;
  queryEmbedding: number[];
  topK: number;
  minSimilarity?: number;
}

export interface VectorSearchResult {
  documentId: string;
  chunkId: string;
  chunkIndex: number;
  content: string;
  similarity: number;
}
