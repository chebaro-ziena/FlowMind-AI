export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');

/**
 * Provider-independent embedding abstraction. `EmbeddingService` is the only
 * caller; swapping providers means adding a class here and selecting it in
 * EmbeddingsModule — nothing else in the app depends on which provider is used.
 */
export interface EmbeddingProvider {
  /** Identifies which model produced a vector, stored alongside each embedding. */
  readonly model: string;
  /** Must match the pgvector column width (see schema.prisma). */
  readonly dimensions: number;
  /** Batched: one call embeds every text in `texts`, in the same order. */
  generateEmbeddings(texts: string[]): Promise<number[][]>;
}
