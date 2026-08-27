import { VectorRepository } from './vector.repository';

describe('VectorRepository', () => {
  let prisma: { $queryRaw: jest.Mock; $executeRaw: jest.Mock };
  let repository: VectorRepository;

  beforeEach(() => {
    prisma = { $queryRaw: jest.fn().mockResolvedValue([]), $executeRaw: jest.fn().mockReturnValue(1) };
    repository = new VectorRepository(prisma as never);
  });

  describe('search', () => {
    it('scopes the query by organizationId as part of the SQL itself (not filtered after the fact)', async () => {
      await repository.search({
        organizationId: 'org-a',
        queryEmbedding: [1, 2, 3],
        topK: 5,
      });

      const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
      const sql = strings.join('?');
      expect(sql).toContain('d."organizationId" = ?');
      expect(sql).toContain(`d.status = 'READY'`);
      expect(values).toContain('org-a');
      expect(values).toContain('[1,2,3]');
      expect(values).toContain(5);
    });

    it('passes the minimum-similarity threshold through to the query', async () => {
      await repository.search({
        organizationId: 'org-a',
        queryEmbedding: [1, 0, 0],
        topK: 5,
        minSimilarity: 0.42,
      });

      const values = prisma.$queryRaw.mock.calls[0].slice(1);
      expect(values).toContain(0.42);
    });

    it('defaults the similarity threshold to 0 when not provided', async () => {
      await repository.search({ organizationId: 'org-a', queryEmbedding: [1, 0, 0], topK: 5 });

      const values = prisma.$queryRaw.mock.calls[0].slice(1);
      expect(values).toContain(0);
    });

    it('maps distance to similarity (1 - distance) on each returned row', async () => {
      prisma.$queryRaw.mockResolvedValue([
        { documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0, content: 'hello', distance: 0.2 },
      ]);

      const results = await repository.search({
        organizationId: 'org-a',
        queryEmbedding: [1, 0, 0],
        topK: 5,
      });

      expect(results).toEqual([
        { documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0, content: 'hello', similarity: 0.8 },
      ]);
    });
  });

  describe('embeddingUpdateStatements', () => {
    it('builds one raw UPDATE per embedding write, keyed by chunk id', () => {
      const statements = repository.embeddingUpdateStatements([
        { chunkId: 'chunk-1', embedding: [1, 2, 3], model: 'fake-model' },
        { chunkId: 'chunk-2', embedding: [4, 5, 6], model: 'fake-model' },
      ]);

      expect(statements).toHaveLength(2);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);

      const [, ...firstValues] = prisma.$executeRaw.mock.calls[0];
      expect(firstValues).toEqual(['[1,2,3]', 'fake-model', 'chunk-1']);
    });
  });
});
