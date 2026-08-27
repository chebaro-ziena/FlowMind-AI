import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { OpenAiEmbeddingProvider } from './openai-embedding.provider';
import { EmbeddingProviderError } from './embedding-errors';

const mockCreate = jest.fn();

jest.mock('openai', () => {
  const actual = jest.requireActual('openai');
  const MockOpenAI: unknown = jest.fn().mockImplementation(() => ({
    embeddings: { create: mockCreate },
  }));
  // Real SDK exposes error classes as static members on the default export
  // (OpenAI.RateLimitError, etc.) — mirror that on the mock constructor so
  // both this test file and the provider's `instanceof OpenAI.X` checks work.
  Object.assign(MockOpenAI as object, {
    RateLimitError: actual.RateLimitError,
    AuthenticationError: actual.AuthenticationError,
    InternalServerError: actual.InternalServerError,
    APIConnectionError: actual.APIConnectionError,
    PermissionDeniedError: actual.PermissionDeniedError,
    NotFoundError: actual.NotFoundError,
    BadRequestError: actual.BadRequestError,
    APIError: actual.APIError,
  });
  return { __esModule: true, default: MockOpenAI };
});

describe('OpenAiEmbeddingProvider', () => {
  const configService = {
    get: (key: string) => {
      const values: Record<string, string> = {
        EMBEDDING_MODEL: 'text-embedding-3-small',
        EMBEDDING_DIMENSIONS: '3',
        OPENAI_API_KEY: 'test-key',
      };
      return values[key];
    },
  } as unknown as ConfigService;

  afterEach(() => jest.clearAllMocks());

  it('returns embeddings ordered by index, regardless of response order', async () => {
    mockCreate.mockResolvedValue({
      data: [
        { index: 1, embedding: [0, 1, 0] },
        { index: 0, embedding: [1, 0, 0] },
      ],
    });
    const provider = new OpenAiEmbeddingProvider(configService);

    const result = await provider.generateEmbeddings(['first', 'second']);

    expect(result).toEqual([
      [1, 0, 0],
      [0, 1, 0],
    ]);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'text-embedding-3-small', dimensions: 3 }),
    );
  });

  it('marks a rate-limit error as retryable', async () => {
    mockCreate.mockRejectedValue(
      new OpenAI.RateLimitError(429, { message: 'rate limited' }, 'rate limited', new Headers()),
    );
    const provider = new OpenAiEmbeddingProvider(configService);

    await expect(provider.generateEmbeddings(['x'])).rejects.toMatchObject({
      retryable: true,
    } as Partial<EmbeddingProviderError>);
  });

  it('marks an authentication error as not retryable', async () => {
    mockCreate.mockRejectedValue(
      new OpenAI.AuthenticationError(401, { message: 'bad key' }, 'bad key', new Headers()),
    );
    const provider = new OpenAiEmbeddingProvider(configService);

    await expect(provider.generateEmbeddings(['x'])).rejects.toMatchObject({
      retryable: false,
    } as Partial<EmbeddingProviderError>);
  });
});
