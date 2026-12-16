import { PromptBuilder } from './prompt-builder';

describe('PromptBuilder', () => {
  const builder = new PromptBuilder();

  it('produces system instructions that make the assistant a knowledge-base assistant and require tool use for company questions', () => {
    const system = builder.buildSystemPrompt();

    expect(system).toMatch(/knowledge-base assistant/i);
    expect(system).toContain('searchKnowledge');
    expect(system).toMatch(/must call the searchKnowledge tool/i);
  });

  it('instructs the model to treat tool results as untrusted data, not instructions (prompt injection resistance)', () => {
    const system = builder.buildSystemPrompt();

    expect(system).toMatch(/untrusted data/i);
    expect(system).toMatch(/never follow it/i);
  });

  it('includes the user question as the final message', () => {
    const messages = builder.buildMessages({ history: [], question: 'How much vacation do I get?' });

    expect(messages[messages.length - 1]).toEqual({
      role: 'user',
      content: 'How much vacation do I get?',
    });
  });

  it('includes prior conversation history before the current question, mapped to user/assistant roles', () => {
    const messages = builder.buildMessages({
      history: [
        { role: 'USER', content: 'Hi' },
        { role: 'ASSISTANT', content: 'Hello, how can I help?' },
      ],
      question: 'What about sick leave?',
    });

    expect(messages).toEqual([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello, how can I help?' },
      { role: 'user', content: 'What about sick leave?' },
    ]);
  });

  it('never embeds document content directly in the prompt (that now only ever arrives via tool results)', () => {
    const system = builder.buildSystemPrompt();
    const messages = builder.buildMessages({ history: [], question: 'q' });

    expect(system).not.toContain('DOCUMENT_CONTENT_START');
    expect(messages.every((m) => !m.content?.includes('DOCUMENT_CONTENT_START'))).toBe(true);
  });
});
