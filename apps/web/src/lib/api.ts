const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export interface SafeUser {
  id: string;
  email: string;
  name: string | null;
  createdAt: string;
}

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.message ?? 'REQUEST_FAILED');
  }

  return res.json() as Promise<T>;
}

export function register(email: string, password: string, name?: string) {
  return request<{ user: SafeUser }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password, name }),
  });
}

export function login(email: string, password: string) {
  return request<{ user: SafeUser; accessToken: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function refresh() {
  return request<{ accessToken: string }>('/auth/refresh', { method: 'POST' });
}

export function logout() {
  return request<{ success: true }>('/auth/logout', { method: 'POST' });
}

export function me(accessToken: string) {
  return request<SafeUser>('/auth/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  updatedAt: string;
}

export function createOrganization(accessToken: string, name: string) {
  return request<Organization>('/organizations', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ name }),
  });
}

export interface ChatSource {
  sourceId: string;
  documentId: string;
  chunkId: string;
  chunkIndex: number;
  filename: string;
  score: number;
}

export interface ChatResult {
  conversationId: string;
  answer: string;
  sources: ChatSource[];
}

export interface Conversation {
  id: string;
  organizationId: string;
  userId: string;
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  role: 'USER' | 'ASSISTANT' | 'SYSTEM' | 'TOOL';
  content: string;
  sources: ChatSource[] | null;
  createdAt: string;
}

export function createConversation(accessToken: string, organizationId: string, title?: string) {
  return request<Conversation>(`/organizations/${organizationId}/conversations`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ title }),
  });
}

export function listConversations(accessToken: string, organizationId: string) {
  return request<Conversation[]>(`/organizations/${organizationId}/conversations`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function getConversation(accessToken: string, organizationId: string, conversationId: string) {
  return request<Conversation & { messages: ConversationMessage[] }>(
    `/organizations/${organizationId}/conversations/${conversationId}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
}

export function sendMessage(
  accessToken: string,
  organizationId: string,
  conversationId: string,
  message: string,
) {
  return request<ChatResult>(
    `/organizations/${organizationId}/conversations/${conversationId}/messages`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ message }),
    },
  );
}

export interface Workflow {
  id: string;
  organizationId: string;
  createdById: string;
  name: string;
  description: string | null;
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED';
  currentVersion?: number;
  definition?: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowStepRun {
  id: string;
  stepId: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
  attempt: number;
  input: unknown;
  output: unknown;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface WorkflowExecution {
  id: string;
  organizationId: string;
  workflowId: string;
  workflowDefinitionId: string;
  status: 'PENDING' | 'RUNNING' | 'WAITING_APPROVAL' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  triggeredById: string;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  stepRuns?: WorkflowStepRun[];
}

export function listWorkflows(accessToken: string, organizationId: string) {
  return request<Workflow[]>(`/organizations/${organizationId}/workflows`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function createWorkflow(
  accessToken: string,
  organizationId: string,
  name: string,
  definition: unknown,
  description?: string,
) {
  return request<Workflow>(`/organizations/${organizationId}/workflows`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ name, description, definition }),
  });
}

export function setWorkflowActive(
  accessToken: string,
  organizationId: string,
  workflowId: string,
  active: boolean,
) {
  return request<Workflow>(
    `/organizations/${organizationId}/workflows/${workflowId}/${active ? 'activate' : 'pause'}`,
    { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } },
  );
}

export function executeWorkflow(accessToken: string, organizationId: string, workflowId: string) {
  return request<WorkflowExecution>(`/organizations/${organizationId}/workflows/${workflowId}/execute`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function listWorkflowExecutions(accessToken: string, organizationId: string, workflowId: string) {
  return request<WorkflowExecution[]>(`/organizations/${organizationId}/workflows/${workflowId}/executions`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function getWorkflowExecution(accessToken: string, organizationId: string, executionId: string) {
  return request<WorkflowExecution>(`/organizations/${organizationId}/workflows/executions/${executionId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED';

export interface ApprovalRequest {
  id: string;
  organizationId: string;
  workflowExecutionId: string;
  workflowStepRunId: string;
  status: ApprovalStatus;
  title: string;
  description: string | null;
  assignedToUserId: string | null;
  assignedToRole: string | null;
  createdAt: string;
  expiresAt: string | null;
  resolvedAt: string | null;
  resolvedByUserId: string | null;
  resolutionComment: string | null;
  workflowExecution?: { id: string; workflowId: string; status: WorkflowExecution['status'] };
}

export interface ApprovalDetail extends ApprovalRequest {
  context: unknown;
}

export function listApprovals(
  accessToken: string,
  organizationId: string,
  filters?: { status?: ApprovalStatus; assignedToUserId?: string; workflowId?: string },
) {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.assignedToUserId) params.set('assignedToUserId', filters.assignedToUserId);
  if (filters?.workflowId) params.set('workflowId', filters.workflowId);
  const query = params.toString();
  return request<ApprovalRequest[]>(`/organizations/${organizationId}/approvals${query ? `?${query}` : ''}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function getApproval(accessToken: string, organizationId: string, approvalId: string) {
  return request<ApprovalDetail>(`/organizations/${organizationId}/approvals/${approvalId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function approveApproval(accessToken: string, organizationId: string, approvalId: string, comment?: string) {
  return request<ApprovalRequest>(`/organizations/${organizationId}/approvals/${approvalId}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ comment }),
  });
}

export function rejectApproval(accessToken: string, organizationId: string, approvalId: string, comment?: string) {
  return request<ApprovalRequest>(`/organizations/${organizationId}/approvals/${approvalId}/reject`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ comment }),
  });
}

export type NotificationType =
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_APPROVED'
  | 'APPROVAL_REJECTED'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_CANCELLED'
  | 'WORKFLOW_STARTED'
  | 'WORKFLOW_WAITING'
  | 'WORKFLOW_COMPLETED'
  | 'WORKFLOW_FAILED'
  | 'WORKFLOW_CANCELLED';

export interface Notification {
  id: string;
  organizationId: string;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  data: unknown;
  readAt: string | null;
  createdAt: string;
}

/** Event forwarded over the WebSocket (see docs/realtime.md) — same shape the gateway relays from Redis Pub/Sub. */
export interface RealtimeEvent {
  type: string;
  organizationId: string;
  userId?: string;
  data: Record<string, unknown>;
  timestamp: string;
}

export function listNotifications(
  accessToken: string,
  organizationId: string,
  opts?: { limit?: number; offset?: number; unreadOnly?: boolean },
) {
  const params = new URLSearchParams();
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.offset) params.set('offset', String(opts.offset));
  if (opts?.unreadOnly) params.set('unreadOnly', String(opts.unreadOnly));
  const query = params.toString();
  return request<{ items: Notification[]; total: number; limit: number; offset: number }>(
    `/organizations/${organizationId}/notifications${query ? `?${query}` : ''}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
}

export function getUnreadNotificationCount(accessToken: string, organizationId: string) {
  return request<{ count: number }>(`/organizations/${organizationId}/notifications/unread-count`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function markNotificationRead(accessToken: string, organizationId: string, notificationId: string) {
  return request<Notification>(`/organizations/${organizationId}/notifications/${notificationId}/read`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export function markAllNotificationsRead(accessToken: string, organizationId: string) {
  return request<{ updated: number }>(`/organizations/${organizationId}/notifications/read-all`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}
