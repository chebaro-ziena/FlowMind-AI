import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmService } from '../llm/llm.service';
import { LlmMessage } from '../llm/llm-provider.interface';
import { AgentRunResult, ChatSource, ToolCallSummary, ToolExecutionContext } from './agent.types';
import { ToolExecutor } from './tool-executor';
import { ToolRegistry } from './tool.registry';

const TOOL_LIMIT_FALLBACK_ANSWER =
  "I wasn't able to fully resolve that within the allowed number of lookups. " +
  'Please try a more specific question.';

export interface AgentRunParams {
  system: string;
  /** Prior conversation turns, oldest first, ending with the current question as the last `user` message. */
  messages: LlmMessage[];
  context: ToolExecutionContext;
}

/**
 * Runs the bounded LLM <-> tool loop: AgentService -> AgentOrchestrator ->
 * LlmService (+ ToolRegistry/ToolExecutor for tool turns). Hard-capped by
 * AGENT_MAX_TOOL_CALLS — the model gets at most that many tool executions
 * before the final call is forced to answer with whatever it already knows
 * (tools disabled), so the loop can never run indefinitely.
 */
@Injectable()
export class AgentOrchestrator {
  private readonly logger = new Logger(AgentOrchestrator.name);
  private readonly maxToolCalls: number;

  constructor(
    private readonly llmService: LlmService,
    private readonly toolRegistry: ToolRegistry,
    private readonly toolExecutor: ToolExecutor,
    configService: ConfigService,
  ) {
    this.maxToolCalls = Number(configService.get('AGENT_MAX_TOOL_CALLS') ?? 3);
  }

  async run(params: AgentRunParams): Promise<AgentRunResult> {
    const messages: LlmMessage[] = [...params.messages];
    const toolCalls: ToolCallSummary[] = [];
    const sources: ChatSource[] = [];
    let toolCallBudgetRemaining = this.maxToolCalls;

    for (let iteration = 0; iteration <= this.maxToolCalls; iteration += 1) {
      const allowTools = toolCallBudgetRemaining > 0;
      const result = await this.llmService.generateCompletion({
        system: params.system,
        messages,
        tools: allowTools ? this.toolRegistry.toLlmToolDefinitions() : undefined,
      });

      if (result.toolCalls.length === 0) {
        return { answer: result.content ?? TOOL_LIMIT_FALLBACK_ANSWER, sources, toolCalls };
      }

      if (!allowTools) {
        // The model still wants a tool but the budget is exhausted — never
        // execute past the limit; answer safely with what we have instead.
        this.logger.warn('Agent tool-call budget exhausted; forcing a final answer.');
        return { answer: TOOL_LIMIT_FALLBACK_ANSWER, sources, toolCalls };
      }

      messages.push({ role: 'assistant', content: result.content, toolCalls: result.toolCalls });

      for (const call of result.toolCalls) {
        if (toolCallBudgetRemaining <= 0) {
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              success: false,
              error: { code: 'TOOL_CALL_LIMIT_REACHED', message: 'Tool-call limit reached.' },
            }),
          });
          continue;
        }

        const execResult = await this.toolExecutor.execute(call, params.context);
        toolCallBudgetRemaining -= 1;
        toolCalls.push({ name: call.name, success: execResult.success, timestamp: new Date().toISOString() });

        if (execResult.success && this.isSearchKnowledgeResult(call.name, execResult.data)) {
          sources.push(...execResult.data.sources);
        }

        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify(execResult),
        });
      }
    }

    // Unreachable in practice (the loop always returns within maxToolCalls+1
    // iterations), kept as an explicit, safe terminator.
    return { answer: TOOL_LIMIT_FALLBACK_ANSWER, sources, toolCalls };
  }

  private isSearchKnowledgeResult(
    toolName: string,
    data: unknown,
  ): data is { sources: ChatSource[] } {
    return (
      toolName === 'searchKnowledge' &&
      typeof data === 'object' &&
      data !== null &&
      Array.isArray((data as { sources?: unknown }).sources)
    );
  }
}
