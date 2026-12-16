import { FakeLlmProvider } from './fake-llm.provider';

describe('FakeLlmProvider', () => {
  it('echoes the final message as a plain answer by default (no tool calls)', async () => {
    const provider = new FakeLlmProvider();

    const result = await provider.generateCompletion({
      system: 'sys',
      messages: [{ role: 'user', content: 'final question' }],
    });

    expect(result).toEqual({ content: 'FAKE_ANSWER: final question', toolCalls: [] });
    expect(provider.lastRequest?.system).toBe('sys');
  });

  it('returns queued tool-call and final-answer results in order, one per call', async () => {
    const provider = new FakeLlmProvider();
    provider.queueToolCall('searchKnowledge', { query: 'vacation' });
    provider.queueFinalAnswer('You get 20 days.');

    const first = await provider.generateCompletion({ system: 's', messages: [] });
    const second = await provider.generateCompletion({ system: 's', messages: [] });

    expect(first.toolCalls).toEqual([{ id: expect.any(String), name: 'searchKnowledge', arguments: '{"query":"vacation"}' }]);
    expect(first.content).toBeNull();
    expect(second).toEqual({ content: 'You get 20 days.', toolCalls: [] });
  });

  it('records every request for test inspection', async () => {
    const provider = new FakeLlmProvider();
    await provider.generateCompletion({ system: 's1', messages: [] });
    await provider.generateCompletion({ system: 's2', messages: [] });

    expect(provider.requests.map((r) => r.system)).toEqual(['s1', 's2']);
  });
});
