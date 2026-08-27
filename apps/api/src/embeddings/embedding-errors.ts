/**
 * Raised by an EmbeddingProvider (or EmbeddingService) on failure.
 * `retryable` decides whether DocumentProcessorService lets the queue retry
 * the job (transient: rate limit, timeout, provider outage) or fails the
 * document immediately (permanent: bad API key, misconfigured model,
 * dimension mismatch — retrying changes nothing).
 */
export class EmbeddingProviderError extends Error {
  readonly retryable: boolean;

  constructor(message: string, options: { retryable: boolean; cause?: unknown }) {
    super(message);
    this.name = 'EmbeddingProviderError';
    this.retryable = options.retryable;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}
