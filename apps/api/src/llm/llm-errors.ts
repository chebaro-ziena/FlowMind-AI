/**
 * Raised by an LlmProvider on failure. Mirrors EmbeddingProviderError
 * (src/embeddings/embedding-errors.ts): `retryable` decides whether a
 * caller may retry (rate limit, timeout, provider outage) or must fail
 * immediately (bad API key, invalid request — retrying changes nothing).
 */
export class LlmProviderError extends Error {
  readonly retryable: boolean;

  constructor(message: string, options: { retryable: boolean; cause?: unknown }) {
    super(message);
    this.name = 'LlmProviderError';
    this.retryable = options.retryable;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}
