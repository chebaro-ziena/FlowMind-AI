export interface DocumentExtractor {
  extract(buffer: Buffer): Promise<string>;
}
