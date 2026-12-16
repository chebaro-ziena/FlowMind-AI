# Observability & Monitoring (Phase 13)

Structured logging, request correlation, Prometheus metrics, health/readiness
checks, and a provisioned Grafana dashboard across the NestJS API, the
standalone BullMQ worker, and the FastAPI AI service. No distributed tracing,
log-aggregation platform, or external error tracker is introduced — logs stay
structured JSON on stdout, and metrics stay Prometheus text format scraped by
the bundled Prometheus/Grafana stack.

## Logging

Every NestJS process (API, worker) uses `AppLogger`
(`apps/api/src/common/logging/app-logger.service.ts`), wired in as Nest's
logger in `main.ts`/`worker.ts`. It replaces Nest's default console logger
and emits one JSON line per log call:

```json
{"timestamp":"2026-09-07T12:00:00.000Z","level":"log","service":"flowmind-api","environment":"development","context":"HTTP","requestId":"...","event":"http_request","method":"GET","path":"/health","statusCode":200,"duration":3}
```

Fields: `timestamp, level, service, environment, requestId, organizationId?,
userId?, event, message, duration?, statusCode?`.

The FastAPI AI service mirrors the same shape via
`apps/ai/app/logging_config.py`.

**Redaction.** `apps/api/src/common/logging/redact.ts` strips
`authorization`/`cookie`/`password`/`*token` keys from any fields object
before it is serialized (recursively, depth-bounded), and blanks a `body`
field outright on `/auth/login` and `/auth/refresh`. In practice neither the
HTTP logging interceptor nor the exception filter ever reads headers or
request bodies in the first place — redaction is defense in depth, not the
only guard. **No stack trace is ever returned to a client** — see Exception
handling below.

## Request correlation

`RequestIdMiddleware` (`apps/api/src/common/logging/request-id.middleware.ts`)
runs first in the NestJS middleware chain. It reuses an inbound
`X-Request-ID` header if present, otherwise generates one (`crypto.randomUUID`),
stores it on `req.requestId`, and always echoes it back as the `X-Request-ID`
response header. `HttpLoggingInterceptor` and `GlobalExceptionFilter` both
read `req.requestId` so every log line for a request — and the JSON error
body returned to the client — carries the same id.

For background work (workflow execution, approval resolution) that has no
inbound HTTP request, the execution/approval id itself is the correlation
key already threaded through `WorkflowExecutorService`'s and
`ApprovalsService`'s existing log lines (`Workflow execution ${execution.id}
failed: ...`) and now also through the `flowmind_workflow_*` /
`flowmind_approval_*` metrics.

The FastAPI service applies the equivalent behavior in
`apps/ai/app/request_logging.py`.

## Exception handling

`GlobalExceptionFilter` (`apps/api/src/common/filters/global-exception.filter.ts`)
catches every unhandled exception. It logs the full detail server-side (error
type, message, stack, requestId, method, path, status) and returns only a
safe body to the client: an `HttpException`'s own (already client-safe)
message/response passes through, but any other error becomes a generic
`{"statusCode":500,"message":"Internal server error","requestId":"..."}` —
never a stack trace or raw error message.

## Metrics (NestJS)

`prom-client` via `MetricsService` (`apps/api/src/metrics/metrics.service.ts`),
exposed at `GET /metrics` in Prometheus text format by both the API and the
worker process (see below). `MetricsModule` is `@Global()` so any feature
module can inject `MetricsService` directly.

**HTTP** (`HttpMetricsInterceptor`, registered globally in `app.module.ts`):

- `flowmind_http_requests_total{method,route,status}`
- `flowmind_http_request_duration_seconds{method,route,status}`
- `flowmind_http_errors_total{method,route,status}` (4xx/5xx only)

`route` is Express's matched route **pattern** (e.g.
`/organizations/:organizationId/documents`), never the raw URL — no id ever
becomes a label value, keeping cardinality bounded regardless of tenant count.

**Workflows** (`WorkflowExecutorService`):

- `flowmind_workflows_started_total`, `_completed_total`, `_failed_total`,
  `_waiting_total` — incremented at the real `PENDING->RUNNING`,
  `->COMPLETED`, `->FAILED`, `->WAITING_APPROVAL` transitions.
- `flowmind_workflow_execution_duration_seconds{status="completed"|"failed"}`
  — wall-clock from `startedAt` to the terminal transition.
- `flowmind_workflow_retries_total` — incremented once per step attempt
  beyond the first.

  There is **no** `flowmind_workflows_cancelled_total`: Phase 10/12 never
  actually emits a `WORKFLOW_CANCELLED` transition anywhere in
  `WorkflowExecutorService` or `WorkflowsService` (confirmed by inspection —
  the `WORKFLOW_CANCELLED` `NotificationType` enum value exists in the Prisma
  schema but nothing ever creates that notification). Adding the counter
  would have been dead code; it's a known gap in Phase 10/12, not something
  Phase 13 changes.

**Approvals** (`ApprovalsService` + the creation point in
`WorkflowExecutorService.handleApprovalStep`):

- `flowmind_approvals_created_total`, `_approved_total`, `_rejected_total`,
  `_expired_total`, `_cancelled_total`
- `flowmind_approval_resolution_duration_seconds` — `createdAt` to
  resolution, observed on every terminal transition (approved/rejected/
  expired/cancelled).

**Notifications** (`NotificationsService.create`):

- `flowmind_notifications_created_total{type}` — `type` is the
  `NotificationType` Prisma enum (10 fixed values), a safe low-cardinality label.

**WebSocket** (`RealtimeGateway`):

- `flowmind_websocket_connections_active` (gauge)
- `flowmind_websocket_connections_opened_total`, `_closed_total`
- `flowmind_websocket_auth_failures_total` — incremented when the socket.io
  auth middleware rejects a handshake (bad/missing/expired token).

**Redis** (`RealtimePublisherService`, `RealtimeSubscriberService`):

- `flowmind_redis_pubsub_publish_failures_total` — a `PUBLISH` call threw
  (best-effort delivery; the triggering DB transaction already committed).
- `flowmind_redis_connection_failures_total` — an `error` event on either
  dedicated ioredis connection.

## Metrics (FastAPI)

`apps/ai/app/metrics.py`, exposed at `GET /metrics`:

- `flowmind_ai_requests_total{method,route,status}`
- `flowmind_ai_request_duration_seconds{method,route,status}`
- `flowmind_ai_errors_total{method,route,status}`
- `flowmind_ai_rag_requests_total{status}` — reserved for when `apps/ai`
  gains real RAG endpoints (today's RAG pipeline lives entirely in NestJS,
  see `docs/rag.md`); present now so dashboards/alerts don't need a schema
  change later.

Recorded by `RequestLoggingMiddleware` (`apps/ai/app/request_logging.py`),
the same middleware that assigns/echoes `X-Request-ID` and emits the
structured log line. **Prompts, completions, and API keys are never logged
or labeled** — only method/route/status/duration.

## Health & readiness

| Endpoint | NestJS API (`:4000`) | Worker (`:9464`) | AI service (`:8000`) |
|---|---|---|---|
| `GET /health` | liveness only, no dependency calls | same | same |
| `GET /ready` | 200 if Postgres + Redis reachable, else 503 | same | same (TCP-reachability proxy, see below) |
| `GET /metrics` | Prometheus text | Prometheus text | Prometheus text |

`HealthController` (`apps/api/src/health/health.controller.ts`) checks
Postgres via `SELECT 1` on the existing `PrismaService` connection and Redis
via `PING` on a dedicated `ioredis` connection (provided by `HealthModule`,
never shared with BullMQ or the pub/sub connections — a readiness probe must
never queue behind someone else's in-flight command). `/health` never calls
either dependency, so a transient DB/Redis blip cannot make an orchestrator
kill an otherwise-healthy process.

The **worker** process (`apps/api/src/worker.ts`) now runs a full Nest HTTP
application (previously `createApplicationContext`, headless) purely to
serve `/health`, `/ready`, `/metrics` on `WORKER_METRICS_PORT` (default
`9464`) — the workflow/approval-creation counters above are only ever
incremented inside the worker, so without this endpoint they'd never be
scrapable.

The **AI service**'s `/ready` (`apps/ai/app/readiness.py`) uses a bounded
stdlib TCP `connect()` against the host:port parsed from `DATABASE_URL` /
`REDIS_URL` rather than a real query/ping — `apps/ai` doesn't otherwise use
either dependency yet (see `docs/rag.md`: RAG/LLM logic lives in NestJS), so
adding a Postgres/Redis client just for this check would be an unused
dependency. A missing/unset URL is treated as "not configured, don't fail
readiness for it."

## Prometheus

`infrastructure/monitoring/prometheus/prometheus.yml` scrapes three targets
by Docker Compose service name (never `localhost` — containers don't share a
network namespace):

- `flowmind-api` → `api:4000`
- `flowmind-worker` → `worker:9464`
- `flowmind-ai` → `ai:8000`

## Grafana

`infrastructure/monitoring/grafana/provisioning/` auto-provisions a
Prometheus datasource (`http://prometheus:9090`) and a dashboard provider
pointed at `infrastructure/monitoring/grafana/dashboards/`. The single
dashboard, **FlowMind Overview** (`flowmind-overview.json`), has 10 panels:
HTTP request rate, HTTP error rate, HTTP latency (p50/p95/p99), AI service
request rate/errors, workflow execution rate (started/completed/failed/
waiting), workflow duration + retries, approval activity, notification
activity (by type), WebSocket connections, and Redis errors.

## Running the monitoring stack

```bash
docker compose up -d postgres redis api worker ai prometheus grafana
```

- Prometheus UI: http://localhost:9090 (targets: http://localhost:9090/targets)
- Grafana: http://localhost:3001 (login: `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` from `.env`)
- API: http://localhost:4000/health, /ready, /metrics
- Worker: http://localhost:9464/health, /ready, /metrics
- AI: http://localhost:8000/health, /ready, /metrics

## Troubleshooting guide

**API returns 503 on `/ready`.** Check the `checks` field in the response
body — `{"database":"unavailable"}` means Postgres is down/unreachable
(`docker compose logs postgres`, confirm `DATABASE_URL` matches the compose
service name+port); `{"redis":"unavailable"}` means the same for Redis.
`/health` still returns 200 in this state — the process itself is fine.

**Workflow/approval metrics show 0 in Grafana.** These are recorded in the
**worker** process, not the API. Confirm Prometheus's `flowmind-worker`
target is `up` (http://localhost:9090/targets) and that the worker container
is actually running (`docker compose ps worker`) and has processed at least
one workflow execution — the counters start at 0 and only move on real
lifecycle events.

**`flowmind_redis_connection_failures_total` / `_pubsub_publish_failures_total`
climbing.** Redis is flapping or unreachable from the API/worker containers.
Realtime delivery (WebSocket push, live execution/approval updates) is
best-effort and degrades gracefully — the underlying DB state (Notification
rows, WorkflowExecution status) is unaffected — but investigate
`docker compose logs redis` and confirm `REDIS_URL` uses the `redis` service
name, not `localhost`.

**WebSocket connections not showing up / `flowmind_websocket_auth_failures_total`
rising.** The gateway's socket.io auth middleware rejects the handshake
before `connection` ever fires (see `apps/api/src/realtime/realtime.gateway.ts`).
Check that the client is sending a valid, non-expired access token in
`handshake.auth.token` or an `Authorization: Bearer` header, and that
`JWT_SECRET` matches what issued the token.

**AI service `/ready` returns 503 but the AI service seems fine.** The
readiness check is a TCP-reachability probe against `DATABASE_URL`/
`REDIS_URL`'s host:port, not an actual query — confirm those env vars point
at the Docker Compose service names (`postgres`, `redis`), not `localhost`,
when running under `docker compose up`.

**Secrets appearing in logs or `/metrics`.** Should never happen by
construction — the HTTP logging interceptor and exception filter never read
headers/bodies, and every metric label is a route pattern, status code, or a
small fixed enum. If you ever see one, treat it as a regression: grep the
change that introduced it for a new `logger.event(...)` or `.labels(...)`
call reading `req.headers`, `req.body`, or a raw id.
