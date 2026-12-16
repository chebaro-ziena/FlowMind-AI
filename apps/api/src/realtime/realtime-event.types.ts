import { NotificationType } from '@prisma/client';

/** Redis Pub/Sub channels used as the cross-process transport between the API/worker processes and the gateway process. Never subscribable/publishable by clients directly. */
export const REALTIME_CHANNELS = {
  notifications: 'flowmind:notifications',
  workflowEvents: 'flowmind:workflow-events',
  approvalEvents: 'flowmind:approval-events',
} as const;

export type RealtimeChannel = (typeof REALTIME_CHANNELS)[keyof typeof REALTIME_CHANNELS];

export type RealtimeEventType =
  | NotificationType
  | 'WORKFLOW_EXECUTION_UPDATED'
  | 'APPROVAL_UPDATED';

/**
 * Structured event published to Redis and forwarded to sockets in
 * `user:{userId}` / `org:{organizationId}` rooms. Payload (`data`) must stay
 * small — ids/status/timestamp only, never full definitions, execution
 * history, prompts, or secrets.
 */
export interface RealtimeEvent {
  type: RealtimeEventType;
  organizationId: string;
  /** Present when the event targets a single user (e.g. a Notification row); absent for org-wide broadcasts. */
  userId?: string;
  data: Record<string, unknown>;
  timestamp: string;
}
