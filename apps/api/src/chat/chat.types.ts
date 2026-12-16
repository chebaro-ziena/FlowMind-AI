import { ChatSource, ToolCallSummary } from '../agent/agent.types';

export type { ChatSource };

export interface ChatResult {
  conversationId: string;
  answer: string;
  sources: ChatSource[];
  /** Lightweight, non-sensitive record of which tools ran — no arguments, no reasoning. */
  toolCalls: ToolCallSummary[];
}
