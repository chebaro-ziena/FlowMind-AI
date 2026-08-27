import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EMBEDDING_PROVIDER, EmbeddingProvider } from './embedding-provider.interface';
import { EmbeddingProviderError } from './embedding-errors';

/**
 * App-facing embedding API: `generateEmbeddings(text[]) -> vector[]`. Batches
 * requests to the configured provider (EMBEDDING_BATCH_SIZE) and validates
 * every returned vector's dimension before it can reach the database.
 */
@Injectable()
export class EmbeddingService {
  private readonly batchSize: number;

  constructor(
    @Inject(EMBEDDING_PROVIDER) private readonly provider: EmbeddingProvider,
    configService: ConfigService,
  ) {
    this.batchSize = Number(configService.get('EMBEDDING_BATCH_SIZE') ?? 100);
  }

  get model(): string {
    return this.provider.model;
  }

  get dimensions(): number {
    return this.provider.dimensions;
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    const nonEmpty = texts.filter((text) => text.trim().length > 0);
    if (nonEmpty.length !== texts.length) {
      throw new EmbeddingProviderError('EMPTY_CHUNK_TEXT', { retryable: false });
    }

    const batches: string[][] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      batches.push(texts.slice(i, i + this.batchSize));
    }

    const results: number[][] = [];
    for (const batch of batches) {
      const embeddings = await this.provider.generateEmbeddings(batch);
      if (embeddings.length !== batch.length) {
        throw new EmbeddingProviderError('EMBEDDING_COUNT_MISMATCH', { retryable: false });
      }
      for (const embedding of embeddings) {
        if (embedding.length !== this.provider.dimensions) {
          throw new EmbeddingProviderError(
            `EMBEDDING_DIMENSION_MISMATCH: expected ${this.provider.dimensions}, got ${embedding.length}`,
            { retryable: false },
          );
        }
      }
      results.push(...embeddings);
    }

    return results;
  }
}
