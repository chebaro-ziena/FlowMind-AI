import { Injectable } from '@nestjs/common';
import { DocumentExtractor } from './document-extractor.interface';

@Injectable()
export class TxtExtractor implements DocumentExtractor {
  async extract(buffer: Buffer): Promise<string> {
    try {
      return buffer.toString('utf-8');
    } catch (error) {
      throw new Error(`TXT_EXTRACTION_FAILED: ${(error as Error).message}`);
    }
  }
}
