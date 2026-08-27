import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { EmbeddingProvider } from './embedding-provider.interface';
import { EmbeddingProviderError } from './embedding-errors';

@Injectable()
export class OpenAiEmbeddingProvider implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  private readonly client: OpenAI;

  constructor(configService: ConfigService) {
    this.model = configService.get<string>('EMBEDDING_MODEL') ?? 'text-embedding-3-small';
    this.dimensions = Number(configService.get('EMBEDDING_DIMENSIONS') ?? 1536);
    this.client = new OpenAI({ apiKey: configService.get<string>('OPENAI_API_KEY') });
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    try {
      const response = await this.client.embeddings.create({
        model: this.model,
        input: texts,
        dimensions: this.dimensions,
      });
      return response.data
        .sort((a, b) => a.index - b.index)
        .map((item) => item.embedding);
    } catch (error) {
      throw new EmbeddingProviderError(this.describe(error), {
        retryable: this.isRetryable(error),
        cause: error,
      });
    }
  }

  private isRetryable(error: unknown): boolean {
    if (error instanceof OpenAI.RateLimitError) return true;
    if (error instanceof OpenAI.InternalServerError) return true;
    if (error instanceof OpenAI.APIConnectionError) return true;
    if (error instanceof OpenAI.AuthenticationError) return false;
    if (error instanceof OpenAI.PermissionDeniedError) return false;
    if (error instanceof OpenAI.NotFoundError) return false;
    if (error instanceof OpenAI.BadRequestError) return false;
    // Unknown failure shape: default to retryable, bounded by
    // DOCUMENT_PROCESSING_MAX_ATTEMPTS rather than failing permanently on a
    // transient issue we didn't recognize.
    return true;
  }

  private describe(error: unknown): string {
    if (error instanceof OpenAI.APIError) {
      return `EMBEDDING_PROVIDER_ERROR: ${error.status ?? 'unknown_status'}`;
    }
    return 'EMBEDDING_PROVIDER_ERROR';
  }
}
