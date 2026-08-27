/**
 * A processing failure that will not be fixed by retrying (unsupported
 * content, corrupt file, no extractable text). The worker records it and
 * does not ask BullMQ to retry the job.
 */
export class PermanentProcessingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentProcessingError';
  }
}
