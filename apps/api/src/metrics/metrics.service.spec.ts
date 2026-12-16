import { MetricsService } from './metrics.service';

describe('MetricsService', () => {
  it('registers the expected FlowMind metric names', async () => {
    const metrics = new MetricsService();
    const text = await metrics.registry.metrics();

    const expectedNames = [
      'flowmind_http_requests_total',
      'flowmind_http_request_duration_seconds',
      'flowmind_http_errors_total',
      'flowmind_workflows_started_total',
      'flowmind_workflows_completed_total',
      'flowmind_workflows_failed_total',
      'flowmind_workflows_waiting_total',
      'flowmind_workflow_execution_duration_seconds',
      'flowmind_workflow_retries_total',
      'flowmind_approvals_created_total',
      'flowmind_approvals_approved_total',
      'flowmind_approvals_rejected_total',
      'flowmind_approvals_expired_total',
      'flowmind_approvals_cancelled_total',
      'flowmind_approval_resolution_duration_seconds',
      'flowmind_notifications_created_total',
      'flowmind_websocket_connections_active',
      'flowmind_websocket_connections_opened_total',
      'flowmind_websocket_connections_closed_total',
      'flowmind_websocket_auth_failures_total',
      'flowmind_redis_pubsub_publish_failures_total',
      'flowmind_redis_connection_failures_total',
    ];

    for (const name of expectedNames) {
      expect(text).toContain(`# HELP ${name} `);
    }
  });

  it('increments and exposes low-cardinality HTTP labels', async () => {
    const metrics = new MetricsService();
    metrics.httpRequestsTotal.inc({ method: 'GET', route: '/health', status: '200' });
    const text = await metrics.registry.metrics();
    expect(text).toContain('flowmind_http_requests_total{method="GET",route="/health",status="200"} 1');
  });

  it('increments notifications by controlled type enum label', async () => {
    const metrics = new MetricsService();
    metrics.notificationsCreatedTotal.inc({ type: 'WORKFLOW_STARTED' });
    const text = await metrics.registry.metrics();
    expect(text).toContain('flowmind_notifications_created_total{type="WORKFLOW_STARTED"} 1');
  });
});
