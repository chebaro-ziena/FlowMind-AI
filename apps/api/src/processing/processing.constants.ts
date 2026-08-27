export const DOCUMENT_PROCESSING_QUEUE = 'document-processing';

export interface DocumentProcessingJobPayload {
  documentId: string;
  organizationId: string;
}
