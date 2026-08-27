import { ConfigService } from '@nestjs/config';
import { EmbeddingService } from './embedding.service';
import { EmbeddingProvider } from './embedding-provider.interface';
import { EmbeddingProviderError } from './embedding-errors';

describe('EmbeddingService', () => {
  let provider: jest.Mocked<EmbeddingProvider>;

  const makeConfig = (batchSize?: number) =>
    ({
      get: (key: string) => (key === 'EMBEDDING_BATCH_SIZE' ? batchSize : undefined),
    }) as unknown as ConfigService;

  beforeEach(() => {
    provider = {
      model: 'fake-model',
      dimensions: 3,
      generateEmbeddings: jest.fn(),
    };
  });

  it('returns one embedding per input text, in order', async () => {
    provider.generateEmbeddings.mockResolvedValue([
      [1, 0, 0],
      [0, 1, 0],
    ]);
    const service = new EmbeddingService(provider, makeConfig());

    const result = await service.generateEmbeddings(['a', 'b']);

    expect(result).toEqual([
      [1, 0, 0],
      [0, 1, 0],
    ]);
  });

  it('batches requests according to EMBEDDING_BATCH_SIZE', async () => {
    provider.generateEmbeddings.mockImplementation((texts) =>
      Promise.resolve(texts.map(() => [0, 0, 0])),
    );
    const service = new EmbeddingService(provider, makeConfig(2));

    await service.generateEmbeddings(['a', 'b', 'c', 'd', 'e']);

    expect(provider.generateEmbeddings).toHaveBeenCalledTimes(3);
    expect(provider.generateEmbeddings).toHaveBeenNthCalledWith(1, ['a', 'b']);
    expect(provider.generateEmbeddings).toHaveBeenNthCalledWith(2, ['c', 'd']);
    expect(provider.generateEmbeddings).toHaveBeenNthCalledWith(3, ['e']);
  });

  it('rejects empty/whitespace-only chunk text before calling the provider', async () => {
    const service = new EmbeddingService(provider, makeConfig());

    await expect(service.generateEmbeddings(['valid', '   '])).rejects.toThrow(
      EmbeddingProviderError,
    );
    expect(provider.generateEmbeddings).not.toHaveBeenCalled();
  });

  it('rejects a vector whose dimension does not match the configured model', async () => {
    provider.generateEmbeddings.mockResolvedValue([[1, 0, 0, 0]]); // 4 dims, provider declares 3
    const service = new EmbeddingService(provider, makeConfig());

    await expect(service.generateEmbeddings(['a'])).rejects.toThrow(/DIMENSION_MISMATCH/);
  });

  it('rejects a mismatched embedding/text count from the provider', async () => {
    provider.generateEmbeddings.mockResolvedValue([[1, 0, 0]]); // only 1 for 2 inputs
    const service = new EmbeddingService(provider, makeConfig());

    await expect(service.generateEmbeddings(['a', 'b'])).rejects.toThrow(/COUNT_MISMATCH/);
  });
});
