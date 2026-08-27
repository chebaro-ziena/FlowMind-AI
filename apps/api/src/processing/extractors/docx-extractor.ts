import { Injectable } from '@nestjs/common';
import mammoth from 'mammoth';
import { DocumentExtractor } from './document-extractor.interface';

@Injectable()
export class DocxExtractor implements DocumentExtractor {
  async extract(buffer: Buffer): Promise<string> {
    try {
      const result = await mammoth.extractRawText({ buffer });
      return result.value;
    } catch (error) {
      throw new Error(`DOCX_EXTRACTION_FAILED: ${(error as Error).message}`);
    }
  }
}
