import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { OpenAiLlmProvider } from './openai-llm.provider';
import { LlmProviderError } from './llm-errors';

const mockCreate = jest.fn();

jest.mock('openai', () => {
  const actual = jest.requireActual('openai');
  const MockOpenAI: unknown = jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockCreate } },
  }));
  Object.assign(MockOpenAI as object, {
    RateLimitError: actual.RateLimitError,
    AuthenticationError: actual.AuthenticationError,
    InternalServerError: actual.InternalServerError,
    APIConnectionError: actual.APIConnectionError,
    PermissionDeniedError: actual.PermissionDeniedError,
    NotFoundError: actual.NotFoundError,
    BadRequestError: actual.BadRequestError,
    APIError: actual.APIError,
  });
  return { __esModule: true, default: MockOpenAI };
});

describe('OpenAiLlmProvider', () => {
  const configService = {
    get: (key: string) => {
      const values: Record<string, string> = {
        LLM_MODEL: 'gpt-4o-mini',
        LLM_TEMPERATURE: '0.2',
        LLM_MAX_TOKENS: '800',
        OPENAI_API_KEY: 'test-key',
      };
      return values[key];
    },
  } as unknown as ConfigService;

  afterEach(() => jest.clearAllMocks());

  it('returns the completion text and no tool calls for a plain text response', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'the answer', tool_calls: undefined } }] });
    const provider = new OpenAiLlmProvider(configService);

    const result = await provider.generateCompletion({
      system: 'sys prompt',
      messages: [{ role: 'user', content: 'question' }],
    });

    expect(result).toEqual({ content: 'the answer', toolCalls: [] });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: 'sys prompt' },
          { role: 'user', content: 'question' },
        ],
      }),
    );
    // No tools declared -> tools/tool_choice must not be sent.
    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('tools');
  });

  it('sends declared tools and maps a tool-call response back to LlmToolCall[]', async () => {
    mockCreate.mockResolvedValue({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'searchKnowledge', arguments: '{"query":"x"}' } },
            ],
          },
        },
      ],
    });
    const provider = new OpenAiLlmProvider(configService);

    const result = await provider.generateCompletion({
      system: 'sys',
      messages: [{ role: 'user', content: 'q' }],
      tools: [{ name: 'searchKnowledge', description: 'd', parameters: { type: 'object' } }],
    });

    expect(result).toEqual({
      content: null,
      toolCalls: [{ id: 'call_1', name: 'searchKnowledge', arguments: '{"query":"x"}' }],
    });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: [{ type: 'function', function: { name: 'searchKnowledge', description: 'd', parameters: { type: 'object' } } }],
        tool_choice: 'auto',
      }),
    );
  });

  it('includes prior tool calls and tool results when mapping the message history', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'final', tool_calls: undefined } }] });
    const provider = new OpenAiLlmProvider(configService);

    await provider.generateCompletion({
      system: 'sys',
      messages: [
        { role: 'user', content: 'q' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [{ id: 'call_1', name: 'searchKnowledge', arguments: '{"query":"x"}' }],
        },
        { role: 'tool', toolCallId: 'call_1', name: 'searchKnowledge', content: '{"success":true}' },
      ],
    });

    const sentMessages = mockCreate.mock.calls[0][0].messages;
    expect(sentMessages[2]).toMatchObject({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'searchKnowledge', arguments: '{"query":"x"}' } }],
    });
    expect(sentMessages[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '{"success":true}' });
  });

  it('throws a permanent (non-retryable) error when the response has no content and no tool calls', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: null, tool_calls: undefined } }] });
    const provider = new OpenAiLlmProvider(configService);

    await expect(
      provider.generateCompletion({ system: 's', messages: [{ role: 'user', content: 'q' }] }),
    ).rejects.toMatchObject({ retryable: false } as Partial<LlmProviderError>);
  });

  it('marks a rate-limit error as retryable', async () => {
    mockCreate.mockRejectedValue(
      new OpenAI.RateLimitError(429, { message: 'rate limited' }, 'rate limited', new Headers()),
    );
    const provider = new OpenAiLlmProvider(configService);

    await expect(
      provider.generateCompletion({ system: 's', messages: [{ role: 'user', content: 'q' }] }),
    ).rejects.toMatchObject({ retryable: true } as Partial<LlmProviderError>);
  });

  it('marks an authentication error as not retryable', async () => {
    mockCreate.mockRejectedValue(
      new OpenAI.AuthenticationError(401, { message: 'bad key' }, 'bad key', new Headers()),
    );
    const provider = new OpenAiLlmProvider(configService);

    await expect(
      provider.generateCompletion({ system: 's', messages: [{ role: 'user', content: 'q' }] }),
    ).rejects.toMatchObject({ retryable: false } as Partial<LlmProviderError>);
  });
});
