import { Injectable } from '@nestjs/common';
import pdfParse from 'pdf-parse';
import { DocumentExtractor } from './document-extractor.interface';

@Injectable()
export class PdfExtractor implements DocumentExtractor {
  async extract(buffer: Buffer): Promise<string> {
    try {
      const result = await pdfParse(buffer);
      return result.text;
    } catch (error) {
      throw new Error(`PDF_EXTRACTION_FAILED: ${(error as Error).message}`);
    }
  }
}
