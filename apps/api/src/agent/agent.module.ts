import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module';
import { VectorModule } from '../vector/vector.module';
import { AgentOrchestrator } from './agent-orchestrator.service';
import { AgentService } from './agent.service';
import { AGENT_TOOLS } from './agent.constants';
import { ContextBuilder } from './context-builder';
import { SourceMapperService } from './source-mapper.service';
import { ToolExecutor } from './tool-executor';
import { ToolRegistry } from './tool.registry';
import { GetDocumentTool } from './tools/get-document.tool';
import { SearchKnowledgeTool } from './tools/search-knowledge.tool';

@Module({
  imports: [LlmModule, VectorModule],
  providers: [
    ContextBuilder,
    SourceMapperService,
    SearchKnowledgeTool,
    GetDocumentTool,
    {
      provide: AGENT_TOOLS,
      useFactory: (searchKnowledge: SearchKnowledgeTool, getDocument: GetDocumentTool) => [
        searchKnowledge,
        getDocument,
      ],
      inject: [SearchKnowledgeTool, GetDocumentTool],
    },
    ToolRegistry,
    ToolExecutor,
    AgentOrchestrator,
    AgentService,
  ],
  exports: [AgentService, ToolExecutor, ToolRegistry],
})
export class AgentModule {}
