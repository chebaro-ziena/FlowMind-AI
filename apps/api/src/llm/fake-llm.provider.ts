import {
  LlmCompletionRequest,
  LlmCompletionResult,
  LlmProvider,
  LlmToolCall,
} from './llm-provider.interface';

/**
 * Deterministic, no-network stand-in for tests. By default it never calls a
 * tool and just echoes the final user/tool-result message back as the
 * answer. Tests that need to exercise the agent's tool-calling loop can
 * queue scripted responses via `queueToolCall`/`queueFinalAnswer`, consumed
 * in order, one per `generateCompletion` call. Never used outside tests
 * (swapped in via `overrideProvider`).
 */
export class FakeLlmProvider implements LlmProvider {
  readonly model = 'fake-llm-model';
  public lastRequest?: LlmCompletionRequest;
  public readonly requests: LlmCompletionRequest[] = [];
  private readonly scriptedResults: LlmCompletionResult[] = [];

  /** Queue a turn where the model requests a tool call instead of answering. */
  queueToolCall(name: string, args: Record<string, unknown>, id = `call_${this.scriptedResults.length}`): void {
    const toolCall: LlmToolCall = { id, name, arguments: JSON.stringify(args) };
    this.scriptedResults.push({ content: null, toolCalls: [toolCall] });
  }

  /** Queue a turn where the model gives a final text answer (no more tool calls). */
  queueFinalAnswer(content: string): void {
    this.scriptedResults.push({ content, toolCalls: [] });
  }

  async generateCompletion(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.lastRequest = request;
    this.requests.push(request);

    if (this.scriptedResults.length > 0) {
      return this.scriptedResults.shift() as LlmCompletionResult;
    }

    const lastMessage = request.messages[request.messages.length - 1];
    const echoed = lastMessage?.content ?? '';
    return { content: `FAKE_ANSWER: ${echoed}`, toolCalls: [] };
  }
}
