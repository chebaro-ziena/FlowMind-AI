import { Injectable } from '@nestjs/common';
import { DocumentExtractor } from './document-extractor.interface';
import { DocxExtractor } from './docx-extractor';
import { PdfExtractor } from './pdf-extractor';
import { TxtExtractor } from './txt-extractor';

@Injectable()
export class ExtractorFactory {
  constructor(
    private readonly pdfExtractor: PdfExtractor,
    private readonly docxExtractor: DocxExtractor,
    private readonly txtExtractor: TxtExtractor,
  ) {}

  /** Selects an extractor by the document's already-validated (Phase 5) mime type. */
  forMimeType(mimeType: string): DocumentExtractor | undefined {
    switch (mimeType) {
      case 'application/pdf':
        return this.pdfExtractor;
      case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
        return this.docxExtractor;
      case 'text/plain':
        return this.txtExtractor;
      default:
        return undefined;
    }
  }
}
