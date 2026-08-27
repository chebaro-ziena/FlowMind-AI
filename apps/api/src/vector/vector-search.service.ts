import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmbeddingService } from '../embeddings/embedding.service';
import { VectorRepository } from './vector.repository';
import { VectorSearchResult } from './vector.types';

export interface SemanticSearchParams {
  organizationId: string;
  query: string;
  topK?: number;
}

/**
 * VectorSearchService -> VectorRepository -> PostgreSQL/pgvector. The only
 * entry point for semantic search: embeds the query server-side (clients
 * never supply a raw vector) and enforces topK bounds before hitting the DB.
 */
@Injectable()
export class VectorSearchService {
  private readonly defaultTopK: number;
  private readonly maxTopK: number;
  private readonly minSimilarity: number;

  constructor(
    private readonly embeddingService: EmbeddingService,
    private readonly vectorRepository: VectorRepository,
    configService: ConfigService,
  ) {
    this.defaultTopK = Number(configService.get('VECTOR_SEARCH_DEFAULT_TOP_K') ?? 5);
    this.maxTopK = Number(configService.get('VECTOR_SEARCH_MAX_TOP_K') ?? 20);
    this.minSimilarity = Number(configService.get('VECTOR_SEARCH_MIN_SIMILARITY') ?? 0);
  }

  async search({ organizationId, query, topK }: SemanticSearchParams): Promise<VectorSearchResult[]> {
    if (!query.trim()) {
      throw new BadRequestException('QUERY_REQUIRED');
    }

    const resolvedTopK = topK ?? this.defaultTopK;
    if (resolvedTopK <= 0 || resolvedTopK > this.maxTopK) {
      throw new BadRequestException(`TOP_K_OUT_OF_RANGE: must be between 1 and ${this.maxTopK}`);
    }

    const [queryEmbedding] = await this.embeddingService.generateEmbeddings([query]);

    return this.vectorRepository.search({
      organizationId,
      queryEmbedding,
      topK: resolvedTopK,
      minSimilarity: this.minSimilarity,
    });
  }
}
