import { Injectable } from '@nestjs/common';
import { LlmMessage } from '../llm/llm-provider.interface';
import { AgentOrchestrator } from './agent-orchestrator.service';
import { AgentRunResult, ToolExecutionContext } from './agent.types';

export interface AgentRequest {
  system: string;
  messages: LlmMessage[];
  context: ToolExecutionContext;
}

/** Public entry point for the agent layer — ChatService depends on this, not on AgentOrchestrator directly. */
@Injectable()
export class AgentService {
  constructor(private readonly orchestrator: AgentOrchestrator) {}

  run(request: AgentRequest): Promise<AgentRunResult> {
    return this.orchestrator.run(request);
  }
}
