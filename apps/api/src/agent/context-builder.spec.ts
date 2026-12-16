import { ContextBuilder } from './context-builder';
import { VectorSearchResult } from '../vector/vector.types';

const chunk = (overrides: Partial<VectorSearchResult>): VectorSearchResult => ({
  documentId: 'doc-1',
  chunkId: 'chunk-1',
  chunkIndex: 0,
  content: 'x'.repeat(100),
  similarity: 0.9,
  ...overrides,
});

describe('ContextBuilder', () => {
  const builder = new ContextBuilder();

  it('assigns sequential source ids in the given (already-ranked) order', () => {
    const result = builder.build(
      [
        chunk({ chunkId: 'a', similarity: 0.95 }),
        chunk({ chunkId: 'b', similarity: 0.8 }),
      ],
      10000,
    );

    expect(result.entries.map((e) => e.sourceId)).toEqual(['S1', 'S2']);
    expect(result.entries.map((e) => e.chunkId)).toEqual(['a', 'b']);
  });

  it('preserves document/chunk identity and similarity score on each entry', () => {
    const result = builder.build(
      [chunk({ documentId: 'doc-9', chunkId: 'chunk-9', chunkIndex: 4, similarity: 0.77 })],
      10000,
    );

    expect(result.entries[0]).toMatchObject({
      documentId: 'doc-9',
      chunkId: 'chunk-9',
      chunkIndex: 4,
      similarity: 0.77,
    });
  });

  it('stops adding chunks once the char budget would be exceeded', () => {
    const chunks = [
      chunk({ chunkId: 'a', content: 'x'.repeat(400) }),
      chunk({ chunkId: 'b', content: 'y'.repeat(400) }),
      chunk({ chunkId: 'c', content: 'z'.repeat(400) }),
    ];

    const result = builder.build(chunks, 900); // fits 2 chunks (800), not the 3rd (1200)

    expect(result.entries.map((e) => e.chunkId)).toEqual(['a', 'b']);
  });

  it('never truncates a chunk — includes at least one whole chunk even if it exceeds the budget', () => {
    const oversized = chunk({ chunkId: 'huge', content: 'x'.repeat(50000) });

    const result = builder.build([oversized], 100);

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].content).toHaveLength(50000);
  });

  it('returns no entries for an empty chunk list', () => {
    expect(builder.build([], 10000).entries).toEqual([]);
  });
});
