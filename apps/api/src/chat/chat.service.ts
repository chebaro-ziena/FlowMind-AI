import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { AgentService } from '../agent/agent.service';
import { ToolCallSummary } from '../agent/agent.types';
import { PermissionKey } from '../common/permissions';
import { LlmProviderError } from '../llm/llm-errors';
import { ConversationTurn, PromptBuilder } from './prompt-builder';
import { ChatResult, ChatSource } from './chat.types';

const CONVERSATION_SELECT = {
  id: true,
  organizationId: true,
  userId: true,
  title: true,
  createdAt: true,
  updatedAt: true,
} as const;

const MESSAGE_SELECT = {
  id: true,
  conversationId: true,
  role: true,
  content: true,
  sources: true,
  toolCalls: true,
  createdAt: true,
} as const;

/**
 * Owns conversation/message persistence and delegates answer generation to
 * the agent layer: ChatService -> AgentService -> AgentOrchestrator ->
 * LlmService (+ tools, including searchKnowledge which wraps Phase 7's
 * VectorSearchService — reused unmodified). Tenant isolation: every
 * conversation query is scoped by (id + organizationId + userId) together,
 * and tool execution only ever sees a server-derived organizationId.
 */
@Injectable()
export class ChatService {
  private readonly ragMaxHistoryMessages: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentService: AgentService,
    private readonly promptBuilder: PromptBuilder,
    configService: ConfigService,
  ) {
    this.ragMaxHistoryMessages = Number(configService.get('RAG_MAX_HISTORY_MESSAGES') ?? 6);
  }

  async createConversation(organizationId: string, userId: string, title?: string) {
    return this.prisma.aIConversation.create({
      data: { organizationId, userId, title: title ?? null },
      select: CONVERSATION_SELECT,
    });
  }

  async listConversations(organizationId: string, userId: string) {
    return this.prisma.aIConversation.findMany({
      where: { organizationId, userId },
      orderBy: { updatedAt: 'desc' },
      select: CONVERSATION_SELECT,
    });
  }

  async getConversation(organizationId: string, userId: string, conversationId: string) {
    const conversation = await this.loadOwnedConversation(organizationId, userId, conversationId);
    const messages = await this.prisma.aIMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      select: MESSAGE_SELECT,
    });
    return { ...conversation, messages };
  }

  /** Powers both POST /chat (conversationId omitted -> new conversation) and POST /conversations/:id/messages. */
  async sendMessage(
    organizationId: string,
    userId: string,
    message: string,
    permissions: PermissionKey[],
    conversationId?: string,
  ): Promise<ChatResult> {
    const conversation = conversationId
      ? await this.loadOwnedConversation(organizationId, userId, conversationId)
      : await this.createConversation(organizationId, userId, this.deriveTitle(message));

    const history = await this.loadRecentHistory(conversation.id);

    await this.prisma.aIMessage.create({
      data: { conversationId: conversation.id, role: 'USER', content: message },
    });

    let answer: string;
    let sources: ChatSource[];
    let toolCalls: ToolCallSummary[];

    try {
      const result = await this.agentService.run({
        system: this.promptBuilder.buildSystemPrompt(),
        messages: this.promptBuilder.buildMessages({ history, question: message }),
        context: { organizationId, userId, permissions },
      });
      answer = result.answer;
      sources = result.sources;
      toolCalls = result.toolCalls;
    } catch (error) {
      if (error instanceof LlmProviderError) {
        // The user's message is already persisted; no assistant message is
        // written for a failed generation.
        throw new ServiceUnavailableException('CHAT_GENERATION_FAILED');
      }
      throw error;
    }

    const assistantMessage = await this.prisma.aIMessage.create({
      data: {
        conversationId: conversation.id,
        role: 'ASSISTANT',
        content: answer,
        sources: sources.length > 0 ? (sources as unknown as object[]) : undefined,
        toolCalls: toolCalls.length > 0 ? (toolCalls as unknown as object[]) : undefined,
      },
      select: MESSAGE_SELECT,
    });
    // Bump conversation.updatedAt so the conversation list reflects recent activity.
    await this.prisma.aIConversation.update({ where: { id: conversation.id }, data: {} });

    return { conversationId: conversation.id, answer: assistantMessage.content, sources, toolCalls };
  }

  /** Tenant isolation: a conversation is only ever loaded scoped to org + owner together. */
  private async loadOwnedConversation(organizationId: string, userId: string, conversationId: string) {
    const conversation = await this.prisma.aIConversation.findFirst({
      where: { id: conversationId, organizationId, userId },
      select: CONVERSATION_SELECT,
    });
    if (!conversation) {
      throw new NotFoundException('CONVERSATION_NOT_FOUND');
    }
    return conversation;
  }

  private async loadRecentHistory(conversationId: string): Promise<ConversationTurn[]> {
    if (this.ragMaxHistoryMessages <= 0) {
      return [];
    }
    const rows = await this.prisma.aIMessage.findMany({
      where: { conversationId, role: { in: ['USER', 'ASSISTANT'] } },
      orderBy: { createdAt: 'desc' },
      take: this.ragMaxHistoryMessages,
      select: { role: true, content: true },
    });
    return rows
      .reverse()
      .map((row) => ({ role: row.role as 'USER' | 'ASSISTANT', content: row.content }));
  }

  private deriveTitle(message: string): string {
    const trimmed = message.trim();
    return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
  }
}
