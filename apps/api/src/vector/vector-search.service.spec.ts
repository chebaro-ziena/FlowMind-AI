import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VectorSearchService } from './vector-search.service';
import { EmbeddingService } from '../embeddings/embedding.service';
import { VectorRepository } from './vector.repository';

describe('VectorSearchService', () => {
  let embeddingService: jest.Mocked<Pick<EmbeddingService, 'generateEmbeddings'>>;
  let vectorRepository: jest.Mocked<Pick<VectorRepository, 'search'>>;

  const configService = {
    get: (key: string) => {
      const values: Record<string, string> = {
        VECTOR_SEARCH_DEFAULT_TOP_K: '5',
        VECTOR_SEARCH_MAX_TOP_K: '20',
        VECTOR_SEARCH_MIN_SIMILARITY: '0.1',
      };
      return values[key];
    },
  } as unknown as ConfigService;

  beforeEach(() => {
    embeddingService = { generateEmbeddings: jest.fn().mockResolvedValue([[1, 0, 0]]) };
    vectorRepository = { search: jest.fn().mockResolvedValue([]) };
  });

  const build = () =>
    new VectorSearchService(embeddingService as never, vectorRepository as never, configService);

  it('embeds the query server-side and forwards it to the repository, scoped by organization', async () => {
    const service = build();

    await service.search({ organizationId: 'org-a', query: 'vacation policy' });

    expect(embeddingService.generateEmbeddings).toHaveBeenCalledWith(['vacation policy']);
    expect(vectorRepository.search).toHaveBeenCalledWith({
      organizationId: 'org-a',
      queryEmbedding: [1, 0, 0],
      topK: 5,
      minSimilarity: 0.1,
    });
  });

  it('uses the provided topK when given', async () => {
    const service = build();

    await service.search({ organizationId: 'org-a', query: 'q', topK: 3 });

    expect(vectorRepository.search).toHaveBeenCalledWith(expect.objectContaining({ topK: 3 }));
  });

  it('rejects an empty query without calling the embedding provider', async () => {
    const service = build();

    await expect(service.search({ organizationId: 'org-a', query: '   ' })).rejects.toThrow(
      BadRequestException,
    );
    expect(embeddingService.generateEmbeddings).not.toHaveBeenCalled();
  });

  it('rejects topK above the configured maximum', async () => {
    const service = build();

    await expect(
      service.search({ organizationId: 'org-a', query: 'q', topK: 999 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a non-positive topK', async () => {
    const service = build();

    await expect(service.search({ organizationId: 'org-a', query: 'q', topK: 0 })).rejects.toThrow(
      BadRequestException,
    );
  });
});
