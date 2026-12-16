import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import {
  LlmCompletionRequest,
  LlmCompletionResult,
  LlmProvider,
  LlmToolCall,
} from './llm-provider.interface';
import { LlmProviderError } from './llm-errors';

@Injectable()
export class OpenAiLlmProvider implements LlmProvider {
  readonly model: string;
  private readonly temperature: number;
  private readonly maxTokens: number;
  private readonly client: OpenAI;

  constructor(configService: ConfigService) {
    this.model = configService.get<string>('LLM_MODEL') ?? 'gpt-4o-mini';
    this.temperature = Number(configService.get('LLM_TEMPERATURE') ?? 0.2);
    this.maxTokens = Number(configService.get('LLM_MAX_TOKENS') ?? 800);
    // Same OpenAI account/key as the Phase 7 embedding provider.
    this.client = new OpenAI({ apiKey: configService.get<string>('OPENAI_API_KEY') });
  }

  async generateCompletion(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    try {
      const tools: ChatCompletionTool[] | undefined = request.tools?.map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      }));

      const response = await this.client.chat.completions.create({
        model: this.model,
        temperature: this.temperature,
        max_tokens: this.maxTokens,
        messages: [
          { role: 'system', content: request.system },
          ...request.messages.map((message) => this.toOpenAiMessage(message)),
        ],
        ...(tools && tools.length > 0 ? { tools, tool_choice: 'auto' as const } : {}),
      });

      const choice = response.choices[0]?.message;
      if (!choice) {
        throw new LlmProviderError('EMPTY_LLM_RESPONSE', { retryable: false });
      }

      const toolCalls: LlmToolCall[] = (choice.tool_calls ?? [])
        .filter((call) => call.type === 'function')
        .map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments }));

      if (toolCalls.length === 0 && !choice.content) {
        throw new LlmProviderError('EMPTY_LLM_RESPONSE', { retryable: false });
      }

      return { content: choice.content ?? null, toolCalls };
    } catch (error) {
      if (error instanceof LlmProviderError) {
        throw error;
      }
      throw new LlmProviderError(this.describe(error), {
        retryable: this.isRetryable(error),
        cause: error,
      });
    }
  }

  private toOpenAiMessage(message: LlmCompletionRequest['messages'][number]): ChatCompletionMessageParam {
    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.toolCallId ?? '', content: message.content ?? '' };
    }
    if (message.role === 'assistant') {
      return {
        role: 'assistant',
        content: message.content,
        ...(message.toolCalls && message.toolCalls.length > 0
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: 'function' as const,
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      };
    }
    return { role: 'user', content: message.content ?? '' };
  }

  private isRetryable(error: unknown): boolean {
    if (error instanceof OpenAI.RateLimitError) return true;
    if (error instanceof OpenAI.InternalServerError) return true;
    if (error instanceof OpenAI.APIConnectionError) return true;
    if (error instanceof OpenAI.AuthenticationError) return false;
    if (error instanceof OpenAI.PermissionDeniedError) return false;
    if (error instanceof OpenAI.NotFoundError) return false;
    if (error instanceof OpenAI.BadRequestError) return false;
    // Unknown failure shape: default to retryable, bounded by the caller's
    // own retry limit rather than failing permanently on something we
    // didn't recognize.
    return true;
  }

  private describe(error: unknown): string {
    if (error instanceof OpenAI.APIError) {
      return `LLM_PROVIDER_ERROR: ${error.status ?? 'unknown_status'}`;
    }
    return 'LLM_PROVIDER_ERROR';
  }
}
