import { ConfigService } from '@nestjs/config';
import { SearchKnowledgeTool } from './search-knowledge.tool';
import { ContextBuilder } from '../context-builder';
import { SourceMapperService } from '../source-mapper.service';
import { VectorSearchService } from '../../vector/vector-search.service';
import { ToolExecutionContext } from '../agent.types';
import { PermissionKey } from '../../common/permissions';

describe('SearchKnowledgeTool', () => {
  let vectorSearchService: jest.Mocked<Pick<VectorSearchService, 'search'>>;
  let sourceMapper: jest.Mocked<Pick<SourceMapperService, 'mapToSources'>>;
  const contextBuilder = new ContextBuilder();
  const context: ToolExecutionContext = {
    organizationId: 'org-a',
    userId: 'user-1',
    permissions: [PermissionKey.DocumentRead],
  };

  const configService = {
    get: (key: string) => {
      const values: Record<string, string> = {
        RAG_TOP_K: '5',
        RAG_MIN_SIMILARITY: '0.2',
        RAG_CONTEXT_CHAR_BUDGET: '6000',
      };
      return values[key];
    },
  } as unknown as ConfigService;

  const build = () =>
    new SearchKnowledgeTool(vectorSearchService as never, contextBuilder, sourceMapper as never, configService);

  beforeEach(() => {
    vectorSearchService = { search: jest.fn() };
    sourceMapper = { mapToSources: jest.fn() };
  });

  it('declares document:read as its required permission', () => {
    expect(build().requiredPermission).toBe(PermissionKey.DocumentRead);
  });

  it('searches using the organizationId from the trusted context, never from tool input', async () => {
    vectorSearchService.search.mockResolvedValue([]);

    await build().execute({ query: 'vacation' }, context);

    expect(vectorSearchService.search).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-a', query: 'vacation' }),
    );
  });

  it('returns a success result with sources when relevant chunks are found', async () => {
    vectorSearchService.search.mockResolvedValue([
      { documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0, content: 'Vacation is 20 days.', similarity: 0.9 },
    ]);
    sourceMapper.mapToSources.mockResolvedValue([
      { sourceId: 'S1', documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0, filename: 'handbook.pdf', score: 0.9 },
    ]);

    const result = await build().execute({ query: 'vacation' }, context);

    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { results: unknown[]; sources: unknown[] };
      expect(data.results).toHaveLength(1);
      expect(data.sources).toEqual([
        { sourceId: 'S1', documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0, filename: 'handbook.pdf', score: 0.9 },
      ]);
    }
  });

  it('drops chunks below the similarity threshold and returns an empty, still-successful result', async () => {
    vectorSearchService.search.mockResolvedValue([
      { documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0, content: 'barely related', similarity: 0.05 },
    ]);

    const result = await build().execute({ query: 'unrelated' }, context);

    expect(result).toEqual({
      success: true,
      data: { results: [], message: expect.any(String) },
    });
    expect(sourceMapper.mapToSources).not.toHaveBeenCalled();
  });
});
