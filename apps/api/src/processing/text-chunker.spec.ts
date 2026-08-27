import { chunkText } from './text-chunker';

describe('chunkText', () => {
  it('returns a single chunk when text fits within chunkSize', () => {
    const chunks = chunkText('short text', { chunkSize: 100, chunkOverlap: 10 });
    expect(chunks).toEqual(['short text']);
  });

  it('splits longer text into multiple ordered chunks', () => {
    const text = 'a'.repeat(25);
    const chunks = chunkText(text, { chunkSize: 10, chunkOverlap: 0 });
    expect(chunks).toEqual(['a'.repeat(10), 'a'.repeat(10), 'a'.repeat(5)]);
  });

  it('overlaps consecutive chunks by chunkOverlap characters', () => {
    const text = '0123456789'; // 10 chars
    const chunks = chunkText(text, { chunkSize: 6, chunkOverlap: 2 });
    // step = 4: [0-6) "012345", [4-10) "456789"
    expect(chunks).toEqual(['012345', '456789']);
  });

  it('produces the same output for the same input (deterministic)', () => {
    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(20);
    const first = chunkText(text, { chunkSize: 50, chunkOverlap: 10 });
    const second = chunkText(text, { chunkSize: 50, chunkOverlap: 10 });
    expect(first).toEqual(second);
  });

  it('does not lose source text across chunk boundaries (ignoring overlap duplication)', () => {
    const text = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkText(text, { chunkSize: 40, chunkOverlap: 5 });
    const rejoined = chunks.join('');
    for (let i = 0; i < 100; i += 1) {
      expect(rejoined).toContain(`word${i}`);
    }
  });

  it('returns an empty array for empty/whitespace-only text', () => {
    expect(chunkText('   ', { chunkSize: 100, chunkOverlap: 10 })).toEqual([]);
    expect(chunkText('', { chunkSize: 100, chunkOverlap: 10 })).toEqual([]);
  });

  it('rejects a non-positive chunk size', () => {
    expect(() => chunkText('text', { chunkSize: 0, chunkOverlap: 0 })).toThrow(
      'INVALID_CHUNK_SIZE',
    );
  });

  it('rejects overlap greater than or equal to chunk size', () => {
    expect(() => chunkText('text', { chunkSize: 10, chunkOverlap: 10 })).toThrow(
      'INVALID_CHUNK_OVERLAP',
    );
    expect(() => chunkText('text', { chunkSize: 10, chunkOverlap: 20 })).toThrow(
      'INVALID_CHUNK_OVERLAP',
    );
  });
});
