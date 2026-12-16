import { MembershipContext } from '../common/membership-context';

/**
 * Trusted, server-derived context handed to every tool execution.
 * `organizationId`/`userId`/`permissions` come from the authenticated
 * request (JwtAuthGuard + OrganizationMembershipGuard), never from the LLM
 * or tool arguments — a tool's input schema must never include an
 * organizationId field.
 */
export interface ToolExecutionContext {
  organizationId: string;
  userId: string;
  permissions: MembershipContext['permissions'];
}

export interface ToolError {
  code: string;
  message: string;
}

export type ToolResult<T = unknown> =
  | { success: true; data: T }
  | { success: false; error: ToolError };

export interface ToolCallSummary {
  name: string;
  success: boolean;
  timestamp: string;
}

export interface ChatSource {
  sourceId: string;
  documentId: string;
  chunkId: string;
  chunkIndex: number;
  filename: string;
  score: number;
}

export interface AgentRunResult {
  answer: string;
  sources: ChatSource[];
  toolCalls: ToolCallSummary[];
}
