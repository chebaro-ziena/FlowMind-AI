import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatService } from './chat.service';
import { PromptBuilder } from './prompt-builder';
import { AgentService } from '../agent/agent.service';
import { LlmProviderError } from '../llm/llm-errors';
import { PermissionKey } from '../common/permissions';

describe('ChatService', () => {
  let prisma: {
    aIConversation: { create: jest.Mock; findFirst: jest.Mock; findMany: jest.Mock; update: jest.Mock };
    aIMessage: { create: jest.Mock; findMany: jest.Mock };
  };
  let agentService: jest.Mocked<Pick<AgentService, 'run'>>;
  let promptBuilder: jest.Mocked<Pick<PromptBuilder, 'buildSystemPrompt' | 'buildMessages'>>;
  let service: ChatService;

  const configService = {
    get: (key: string) => (key === 'RAG_MAX_HISTORY_MESSAGES' ? '6' : undefined),
  } as unknown as ConfigService;

  const permissions = [PermissionKey.ConversationCreate];

  const conversationRow = {
    id: 'conv-1',
    organizationId: 'org-a',
    userId: 'user-1',
    title: 'Hello',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    prisma = {
      aIConversation: {
        create: jest.fn().mockResolvedValue(conversationRow),
        findFirst: jest.fn().mockResolvedValue(conversationRow),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue(undefined),
      },
      aIMessage: {
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'msg-1', createdAt: new Date(), ...data }),
        ),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    agentService = {
      run: jest.fn().mockResolvedValue({
        answer: 'You get 20 days [S1].',
        sources: [
          { sourceId: 'S1', documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0, filename: 'handbook.pdf', score: 0.9 },
        ],
        toolCalls: [{ name: 'searchKnowledge', success: true, timestamp: new Date().toISOString() }],
      }),
    };
    promptBuilder = {
      buildSystemPrompt: jest.fn().mockReturnValue('sys prompt'),
      buildMessages: jest.fn().mockReturnValue([{ role: 'user', content: 'q' }]),
    };

    service = new ChatService(prisma as never, agentService as never, promptBuilder as never, configService);
  });

  describe('sendMessage', () => {
    it('creates a new conversation, persists both messages, and returns the agent\'s answer/sources/toolCalls', async () => {
      const result = await service.sendMessage('org-a', 'user-1', 'How much vacation do I get?', permissions);

      expect(prisma.aIConversation.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ organizationId: 'org-a', userId: 'user-1' }) }),
      );
      expect(prisma.aIMessage.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ role: 'USER' }) }),
      );
      expect(prisma.aIMessage.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ role: 'ASSISTANT', content: 'You get 20 days [S1].' }),
        }),
      );
      expect(result).toEqual({
        conversationId: 'conv-1',
        answer: 'You get 20 days [S1].',
        sources: [
          { sourceId: 'S1', documentId: 'doc-1', chunkId: 'chunk-1', chunkIndex: 0, filename: 'handbook.pdf', score: 0.9 },
        ],
        toolCalls: [{ name: 'searchKnowledge', success: true, timestamp: expect.any(String) }],
      });
    });

    it('passes a server-derived organizationId (never client input) into the agent tool context', async () => {
      await service.sendMessage('org-a', 'user-1', 'question', permissions);

      expect(agentService.run).toHaveBeenCalledWith(
        expect.objectContaining({
          context: { organizationId: 'org-a', userId: 'user-1', permissions },
        }),
      );
    });

    it('propagates a safe error and does not persist an assistant message when the LLM/agent fails', async () => {
      agentService.run.mockRejectedValue(new LlmProviderError('LLM_PROVIDER_ERROR: 500', { retryable: true }));

      await expect(
        service.sendMessage('org-a', 'user-1', 'question', permissions),
      ).rejects.toThrow(ServiceUnavailableException);

      // Only the user message was persisted (one aIMessage.create call), never an assistant one.
      expect(prisma.aIMessage.create).toHaveBeenCalledTimes(1);
      expect(prisma.aIMessage.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ role: 'USER' }) }),
      );
    });

    it('loads an existing conversation scoped to organization + owner together (tenant isolation)', async () => {
      await service.sendMessage('org-a', 'user-1', 'follow-up', permissions, 'conv-1');

      expect(prisma.aIConversation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'conv-1', organizationId: 'org-a', userId: 'user-1' } }),
      );
      expect(prisma.aIConversation.create).not.toHaveBeenCalled();
    });

    it('rejects sending a message to a conversation that does not belong to this org/user', async () => {
      prisma.aIConversation.findFirst.mockResolvedValue(null);

      await expect(
        service.sendMessage('org-a', 'user-1', 'hi', permissions, 'someone-elses-conversation'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.aIMessage.create).not.toHaveBeenCalled();
    });

    it('includes bounded recent history when building the prompt', async () => {
      prisma.aIMessage.findMany.mockResolvedValue([
        { role: 'ASSISTANT', content: 'previous answer' },
        { role: 'USER', content: 'previous question' },
      ]);

      await service.sendMessage('org-a', 'user-1', 'new question', permissions, 'conv-1');

      expect(prisma.aIMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 6 }));
      expect(promptBuilder.buildMessages).toHaveBeenCalledWith({
        history: [
          { role: 'USER', content: 'previous question' },
          { role: 'ASSISTANT', content: 'previous answer' },
        ],
        question: 'new question',
      });
    });
  });

  describe('getConversation', () => {
    it("returns 404 for a conversation outside the caller's org/ownership", async () => {
      prisma.aIConversation.findFirst.mockResolvedValue(null);

      await expect(service.getConversation('org-a', 'user-1', 'conv-x')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('listConversations', () => {
    it('scopes the list query by organization and owner', async () => {
      await service.listConversations('org-a', 'user-1');

      expect(prisma.aIConversation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { organizationId: 'org-a', userId: 'user-1' } }),
      );
    });
  });
});
