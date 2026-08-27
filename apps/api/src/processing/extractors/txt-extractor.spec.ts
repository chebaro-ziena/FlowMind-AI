import { TxtExtractor } from './txt-extractor';

describe('TxtExtractor', () => {
  const extractor = new TxtExtractor();

  it('extracts UTF-8 text, including multi-byte characters', async () => {
    const text = await extractor.extract(Buffer.from('Hello, world — café ☕', 'utf-8'));
    expect(text).toBe('Hello, world — café ☕');
  });

  it('returns an empty string for an empty buffer (caller treats as unreadable)', async () => {
    const text = await extractor.extract(Buffer.alloc(0));
    expect(text).toBe('');
  });
});
