import { FakeEmbeddingProvider } from './fake-embedding.provider';

describe('FakeEmbeddingProvider', () => {
  it('produces a vector of the configured dimension', async () => {
    const provider = new FakeEmbeddingProvider(16);
    const [vector] = await provider.generateEmbeddings(['hello world']);
    expect(vector).toHaveLength(16);
  });

  it('is deterministic for the same input', async () => {
    const provider = new FakeEmbeddingProvider(16);
    const [a] = await provider.generateEmbeddings(['vacation request policy']);
    const [b] = await provider.generateEmbeddings(['vacation request policy']);
    expect(a).toEqual(b);
  });

  it('produces different vectors for different text', async () => {
    const provider = new FakeEmbeddingProvider(16);
    const [a] = await provider.generateEmbeddings(['vacation request policy']);
    const [b] = await provider.generateEmbeddings(['completely unrelated database schema']);
    expect(a).not.toEqual(b);
  });

  it('embeds texts sharing more words closer together (cosine similarity)', async () => {
    const provider = new FakeEmbeddingProvider(32);
    const [query, similar, unrelated] = await provider.generateEmbeddings([
      'how do employees request vacation time',
      'employees can request vacation time via the portal',
      'the database uses PostgreSQL with pgvector',
    ]);

    const cosine = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);

    expect(cosine(query, similar)).toBeGreaterThan(cosine(query, unrelated));
  });
});
