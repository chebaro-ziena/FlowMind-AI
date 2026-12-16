# Real-Time Updates (Phase 12)

## Architecture

Two processes can produce events — the HTTP API (`apps/api/src/main.ts`) and the standalone worker (`apps/api/src/worker.ts`, running `WorkflowExecutorService`) — but only the API process runs the WebSocket (socket.io) server. Redis Pub/Sub is the transport that bridges them:

```
worker process                 API process
┌────────────────────┐         ┌──────────────────────────────┐
│ WorkflowExecutor    │         │ RealtimeSubscriberService     │
│ ApprovalsService ────publish──▶  (SUBSCRIBE, separate conn)  │
│  via RealtimePublisher│       │        │                      │
└────────────────────┘         │        ▼                      │
                                │  RealtimeGateway (socket.io)  │
                                │   .to(`user:{id}`) /          │
                                │   .to(`org:{id}`) .emit(...)  │
                                └──────────────────────────────┘
                                          │
                                     browser client
```

- `RealtimePublisherService` (`apps/api/src/realtime/realtime-publisher.service.ts`) — publish-only, safe in any process. Uses its own dedicated `ioredis` connection from the existing `createRedisConnection()` factory (`apps/api/src/processing/redis-connection.ts`), matching how BullMQ's `Queue`/`Worker` each already get their own connection. Never subscribes, so it never conflicts with a connection in subscriber mode.
- `RealtimeSubscriberService` (`apps/api/src/realtime/realtime-subscriber.service.ts`) — subscribe-only, runs only in the API process (`RealtimeGatewayModule`, imported by `AppModule` only). Its own dedicated connection, since ioredis puts a connection into subscriber-only mode once `SUBSCRIBE` is called.
- `RealtimeGateway` (`apps/api/src/realtime/realtime.gateway.ts`) — NestJS `@WebSocketGateway` on `@nestjs/websockets` + `socket.io` (already-idiomatic Nest integration; added as a dependency for this phase since nothing WS-capable existed yet).

## Redis Pub/Sub channels

| channel                      | published from                                   | published to                          |
|-------------------------------|---------------------------------------------------|----------------------------------------|
| `flowmind:notifications`      | `NotificationsService.create()`                    | `user:{userId}` room only              |
| `flowmind:workflow-events`    | `WorkflowExecutorService` lifecycle transitions    | `org:{organizationId}` room            |
| `flowmind:approval-events`    | `WorkflowExecutorService` (created) / `ApprovalsService` (resolved/cancelled) | `org:{organizationId}` room |

Clients never publish to Redis directly — there is no client → Redis path. The gateway only ever *forwards* what `RealtimeSubscriberService` receives.

## Event format

```ts
interface RealtimeEvent {
  type: string;              // e.g. "APPROVAL_REQUIRED", "WORKFLOW_EXECUTION_UPDATED", "APPROVAL_UPDATED"
  organizationId: string;
  userId?: string;           // present only for user-targeted events (notifications)
  data: Record<string, unknown>; // ids/status/timestamp only — never definitions, execution history, prompts, or secrets
  timestamp: string;         // ISO 8601
}
```

Delivered to the client on the `event` socket.io event name (`socket.on('event', (e: RealtimeEvent) => ...)`).

## Auth

`RealtimeGateway.handleConnection` reuses the same JWT verification as the HTTP `JwtAuthGuard`: `JwtService.verifyAsync` with the same `JWT_SECRET`, then `AuthService.getSafeUserById` — no separate JWT implementation. The token is read from `socket.handshake.auth.token` (or an `Authorization: Bearer` header as a fallback). A missing/invalid/expired token, or a token for a user that no longer exists, disconnects the socket immediately.

## Tenant isolation / room assignment

After auth, the gateway loads the user's memberships from the database and joins the socket to:

- `user:{userId}` — always, for personal notifications.
- `org:{organizationId}` — once per organization the user actually belongs to.

Room membership is **always server-computed from the DB**, never from anything the client sends — there is no "join room" message a client can send. `RealtimeGateway.forward()` picks the room from the event's own `organizationId`/`userId`, so an event for org A is structurally undeliverable to a socket that never joined `org:A`.

## Reconnection / recovery

- The frontend client (`apps/web/src/lib/realtime-client.ts`) wraps `socket.io-client`, which handles reconnection with backoff natively (`reconnectionDelay` 1s, capped at 15s).
- REST remains the source of truth: `apps/web/src/lib/use-realtime.ts` is a thin subscribe hook; pages that consume it (bell, `workflows-test`, `approvals-test`) treat every event only as a trigger to **refetch from REST**, never as authoritative state by itself. On initial load and after a reconnect, nothing assumes missed events were delivered — the next refetch picks up the real state.

## Security checklist

- WebSocket auth required (reuses `JwtService`/`JWT_SECRET`, same as HTTP).
- Tenant isolation enforced server-side (room membership computed from DB membership rows).
- No arbitrary channel/room subscription — the client never names a room.
- No client → Redis publish path — `RealtimePublisherService` is only ever called from server-side service code.
- No secrets/prompts/stack traces in event payloads or notification `data` (ids/status/timestamps only).
