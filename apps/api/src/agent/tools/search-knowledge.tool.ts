import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IsInt, IsOptional, IsString, Max, Min, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import { PermissionKey } from '../../common/permissions';
import { VectorSearchService } from '../../vector/vector-search.service';
import { ToolExecutionContext, ToolResult } from '../agent.types';
import { ContextBuilder } from '../context-builder';
import { SourceMapperService } from '../source-mapper.service';
import { Tool } from '../tool.interface';

export class SearchKnowledgeInput {
  @IsString()
  @MinLength(1)
  query!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  topK?: number;
}

/**
 * The agent's window into Phase 7 vector search / Phase 8 RAG. Deliberately
 * thin: all retrieval logic (embedding, tenant-scoped SQL, ranking) stays in
 * VectorSearchService — this tool only bounds/shapes the result for the LLM.
 * `organizationId` always comes from the trusted ToolExecutionContext, never
 * from the model — the input schema has no such field to begin with.
 */
@Injectable()
export class SearchKnowledgeTool implements Tool<SearchKnowledgeInput> {
  readonly name = 'searchKnowledge';
  readonly description =
    "Search this organization's knowledge base for content relevant to a query. " +
    'Use this whenever the user asks a company-specific question. Returns relevant excerpts with source ids.';
  readonly inputClass = SearchKnowledgeInput;
  readonly requiredPermission = PermissionKey.DocumentRead;
  readonly parametersSchema = {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'The search query, derived from the user question.' },
      topK: { type: 'integer', minimum: 1, maximum: 10, description: 'Max results to return (default 5).' },
    },
    required: ['query'],
    additionalProperties: false,
  };

  private readonly defaultTopK: number;
  private readonly minSimilarity: number;
  private readonly contextCharBudget: number;

  constructor(
    private readonly vectorSearchService: VectorSearchService,
    private readonly contextBuilder: ContextBuilder,
    private readonly sourceMapper: SourceMapperService,
    configService: ConfigService,
  ) {
    this.defaultTopK = Number(configService.get('RAG_TOP_K') ?? 5);
    this.minSimilarity = Number(configService.get('RAG_MIN_SIMILARITY') ?? 0.2);
    this.contextCharBudget = Number(configService.get('RAG_CONTEXT_CHAR_BUDGET') ?? 6000);
  }

  async execute(input: SearchKnowledgeInput, context: ToolExecutionContext): Promise<ToolResult> {
    const results = await this.vectorSearchService.search({
      organizationId: context.organizationId,
      query: input.query,
      topK: input.topK ?? this.defaultTopK,
    });
    const relevant = results.filter((chunk) => chunk.similarity >= this.minSimilarity);

    if (relevant.length === 0) {
      return { success: true, data: { results: [], message: 'No relevant knowledge-base content found.' } };
    }

    const { entries } = this.contextBuilder.build(relevant, this.contextCharBudget);
    const sources = await this.sourceMapper.mapToSources(entries);

    return {
      success: true,
      data: {
        results: entries.map((entry, index) => ({
          sourceId: entry.sourceId,
          content: entry.content,
          filename: sources[index]?.filename ?? 'unknown',
        })),
        sources,
      },
    };
  }
}
