import { EmbeddingProvider } from './embedding-provider.interface';

/**
 * Deterministic, no-network stand-in for tests: a hashed bag-of-words
 * embedding, L2-normalized. Texts sharing more words land closer together
 * under cosine distance, which is enough to exercise ordering in vector
 * search tests without calling a real provider.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly model = 'fake-embedding-model';

  constructor(readonly dimensions: number = 16) {}

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    return texts.map((text) => this.embed(text));
  }

  private embed(text: string): number[] {
    const vector = new Array<number>(this.dimensions).fill(0);
    const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    for (const word of words) {
      vector[this.hash(word) % this.dimensions] += 1;
    }
    const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
    return vector.map((v) => v / norm);
  }

  private hash(word: string): number {
    let hash = 0;
    for (let i = 0; i < word.length; i += 1) {
      hash = (hash * 31 + word.charCodeAt(i)) >>> 0;
    }
    return hash;
  }
}
