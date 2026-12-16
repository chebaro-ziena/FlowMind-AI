import { Injectable } from '@nestjs/common';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

const HTTP_DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const WORKFLOW_DURATION_BUCKETS = [0.5, 1, 2.5, 5, 10, 30, 60, 120, 300];
const APPROVAL_DURATION_BUCKETS = [1, 5, 30, 60, 300, 900, 3600, 21600, 86400];

/**
 * Single shared prom-client Registry for the whole process, plus every
 * FlowMind metric. All labels are kept low-cardinality by construction —
 * route *patterns* (never raw paths with ids), status codes, and small
 * fixed enums (workflow/approval status, notification type) only. Never
 * label with requestId/userId/organizationId/workflowId/approvalId.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  readonly httpRequestsTotal: Counter<'method' | 'route' | 'status'>;
  readonly httpRequestDurationSeconds: Histogram<'method' | 'route' | 'status'>;
  readonly httpErrorsTotal: Counter<'method' | 'route' | 'status'>;

  readonly workflowsStartedTotal: Counter;
  readonly workflowsCompletedTotal: Counter;
  readonly workflowsFailedTotal: Counter;
  readonly workflowsWaitingTotal: Counter;
  readonly workflowExecutionDurationSeconds: Histogram<'status'>;
  readonly workflowRetriesTotal: Counter;

  readonly approvalsCreatedTotal: Counter;
  readonly approvalsApprovedTotal: Counter;
  readonly approvalsRejectedTotal: Counter;
  readonly approvalsExpiredTotal: Counter;
  readonly approvalsCancelledTotal: Counter;
  readonly approvalResolutionDurationSeconds: Histogram;

  readonly notificationsCreatedTotal: Counter<'type'>;

  readonly websocketConnectionsActive: Gauge;
  readonly websocketConnectionsOpenedTotal: Counter;
  readonly websocketConnectionsClosedTotal: Counter;
  readonly websocketAuthFailuresTotal: Counter;

  readonly redisPubsubPublishFailuresTotal: Counter;
  readonly redisConnectionFailuresTotal: Counter;

  constructor() {
    collectDefaultMetrics({ register: this.registry, prefix: 'flowmind_process_' });

    this.httpRequestsTotal = new Counter({
      name: 'flowmind_http_requests_total',
      help: 'Total HTTP requests',
      labelNames: ['method', 'route', 'status'],
      registers: [this.registry],
    });
    this.httpRequestDurationSeconds = new Histogram({
      name: 'flowmind_http_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['method', 'route', 'status'],
      buckets: HTTP_DURATION_BUCKETS,
      registers: [this.registry],
    });
    this.httpErrorsTotal = new Counter({
      name: 'flowmind_http_errors_total',
      help: 'Total HTTP requests that resulted in a 4xx/5xx status',
      labelNames: ['method', 'route', 'status'],
      registers: [this.registry],
    });

    this.workflowsStartedTotal = new Counter({
      name: 'flowmind_workflows_started_total',
      help: 'Total workflow executions started',
      registers: [this.registry],
    });
    this.workflowsCompletedTotal = new Counter({
      name: 'flowmind_workflows_completed_total',
      help: 'Total workflow executions completed successfully',
      registers: [this.registry],
    });
    this.workflowsFailedTotal = new Counter({
      name: 'flowmind_workflows_failed_total',
      help: 'Total workflow executions that failed',
      registers: [this.registry],
    });
    this.workflowsWaitingTotal = new Counter({
      name: 'flowmind_workflows_waiting_total',
      help: 'Total workflow executions that entered a waiting-for-approval state',
      registers: [this.registry],
    });
    this.workflowExecutionDurationSeconds = new Histogram({
      name: 'flowmind_workflow_execution_duration_seconds',
      help: 'Workflow execution duration in seconds, from start to terminal state',
      labelNames: ['status'],
      buckets: WORKFLOW_DURATION_BUCKETS,
      registers: [this.registry],
    });
    this.workflowRetriesTotal = new Counter({
      name: 'flowmind_workflow_retries_total',
      help: 'Total workflow step retry attempts',
      registers: [this.registry],
    });

    this.approvalsCreatedTotal = new Counter({
      name: 'flowmind_approvals_created_total',
      help: 'Total approval requests created',
      registers: [this.registry],
    });
    this.approvalsApprovedTotal = new Counter({
      name: 'flowmind_approvals_approved_total',
      help: 'Total approval requests approved',
      registers: [this.registry],
    });
    this.approvalsRejectedTotal = new Counter({
      name: 'flowmind_approvals_rejected_total',
      help: 'Total approval requests rejected',
      registers: [this.registry],
    });
    this.approvalsExpiredTotal = new Counter({
      name: 'flowmind_approvals_expired_total',
      help: 'Total approval requests that expired unresolved',
      registers: [this.registry],
    });
    this.approvalsCancelledTotal = new Counter({
      name: 'flowmind_approvals_cancelled_total',
      help: 'Total approval requests cancelled (e.g. execution cancelled)',
      registers: [this.registry],
    });
    this.approvalResolutionDurationSeconds = new Histogram({
      name: 'flowmind_approval_resolution_duration_seconds',
      help: 'Time from approval request creation to resolution, in seconds',
      buckets: APPROVAL_DURATION_BUCKETS,
      registers: [this.registry],
    });

    this.notificationsCreatedTotal = new Counter({
      name: 'flowmind_notifications_created_total',
      help: 'Total notifications created',
      labelNames: ['type'],
      registers: [this.registry],
    });

    this.websocketConnectionsActive = new Gauge({
      name: 'flowmind_websocket_connections_active',
      help: 'Current number of active WebSocket connections',
      registers: [this.registry],
    });
    this.websocketConnectionsOpenedTotal = new Counter({
      name: 'flowmind_websocket_connections_opened_total',
      help: 'Total WebSocket connections opened',
      registers: [this.registry],
    });
    this.websocketConnectionsClosedTotal = new Counter({
      name: 'flowmind_websocket_connections_closed_total',
      help: 'Total WebSocket connections closed',
      registers: [this.registry],
    });
    this.websocketAuthFailuresTotal = new Counter({
      name: 'flowmind_websocket_auth_failures_total',
      help: 'Total WebSocket connection attempts rejected during authentication',
      registers: [this.registry],
    });

    this.redisPubsubPublishFailuresTotal = new Counter({
      name: 'flowmind_redis_pubsub_publish_failures_total',
      help: 'Total failures publishing a realtime event to Redis Pub/Sub',
      registers: [this.registry],
    });
    this.redisConnectionFailuresTotal = new Counter({
      name: 'flowmind_redis_connection_failures_total',
      help: 'Total Redis connection failures observed',
      registers: [this.registry],
    });
  }
}
